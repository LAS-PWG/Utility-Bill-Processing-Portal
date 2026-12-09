/**
 * Utility Bills Processing Portal — Google Apps Script Read/Write Bridge (v1.1.0 Optimized)
 *
 * Target Spreadsheet ID: 1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY
 * Primary Worksheet:     Users
 * Companion Worksheet:   AccessLevelDefaults
 *
 * Performance features:
 *   - Single-request `syncAll` action returns metadata, Users, and AccessLevelDefaults in 1 round-trip
 *   - Lock-free reads (LockService acquired only for mutating actions)
 *   - Direct `setValues` write on `createUser` returning the exact `rowIndex` (eliminates post-write re-fetch)
 *
 * Updating an existing deployment (keeps the SAME /exec URL):
 *   1. Open Extensions -> Apps Script in your User DB spreadsheet.
 *   2. Replace Code.gs with this file and click Save.
 *   3. Click Deploy -> Manage deployments -> pencil icon (Edit) -> Version: New version -> Deploy.
 */

var DEFAULT_SPREADSHEET_ID = '1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY';
var DEFAULT_USERS_SHEET = 'Users';
var DEFAULTS_SHEET = 'AccessLevelDefaults';

var USERS_HEADERS = [
  'user_id',
  'username',
  'full_name',
  'email',
  'access_level',
  'default_password_hash',
  'current_password_hash',
  'added_modules',
  'removed_modules',
  'status',
  'created_at',
  'updated_at',
  'last_login'
];

var DEFAULTS_HEADERS = [
  'access_level',
  'default_modules',
  'updated_at',
  'updated_by'
];

var INITIAL_DEFAULTS = [
  ['administrator', 'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports,admin_users'],
  ['sub_administrator', 'bills_intake,meter_validation,tariff_computation,invoice_approval,account_ledger,audit_reports,admin_users'],
  ['supervisor', 'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports'],
  ['processor', 'bills_intake,meter_validation,tariff_computation,account_ledger'],
  ['viewer', 'account_ledger,audit_reports']
];

var READ_ONLY_ACTIONS = {
  syncAll: true,
  inspect: true,
  readUsers: true,
  readAccessDefaults: true
};

function doGet() {
  return jsonResponse_({
    ok: true,
    data: {
      service: 'Utility Bills Processing Portal Sheets Bridge',
      version: '1.1.0',
      spreadsheetId: DEFAULT_SPREADSHEET_ID,
      usersSheetName: DEFAULT_USERS_SHEET,
      supportsSyncAll: true
    }
  });
}

function doPost(e) {
  var lock = null;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var action = String(body.action || '');
    var spreadsheetId = String(body.spreadsheetId || DEFAULT_SPREADSHEET_ID);
    var usersSheetName = String(body.usersSheetName || DEFAULT_USERS_SHEET);

    if (spreadsheetId !== DEFAULT_SPREADSHEET_ID) {
      throw new Error('Spreadsheet ID is restricted to the configured portal database.');
    }

    // Acquire ScriptLock ONLY for mutating operations so reads never wait in a lock queue.
    if (!READ_ONLY_ACTIONS[action]) {
      lock = LockService.getScriptLock();
      lock.waitLock(15000);
    }

    var ss = SpreadsheetApp.openById(spreadsheetId);

    switch (action) {
      case 'syncAll':
        return jsonResponse_({ ok: true, data: syncAll_(ss, usersSheetName) });

      case 'inspect':
        return jsonResponse_({ ok: true, data: inspectDatabase_(ss, usersSheetName) });

      case 'initialize':
        initializeSheetsInternal_(ss, usersSheetName, String(body.updatedBy || 'system'));
        return jsonResponse_({ ok: true, data: syncAll_(ss, usersSheetName) });

      case 'readUsers':
        return jsonResponse_({ ok: true, data: readUsers_(ss, usersSheetName) });

      case 'createUser': {
        var createdRowIndex = createUser_(ss, usersSheetName, body.row);
        return jsonResponse_({ ok: true, data: { created: true, rowIndex: createdRowIndex } });
      }

      case 'updateUser': {
        var updatedRowIndex = updateUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''), body.row);
        return jsonResponse_({ ok: true, data: { updated: true, rowIndex: updatedRowIndex } });
      }

      case 'deleteUser': {
        var deletedRowIndex = deleteUser_(ss, usersSheetName, Number(body.rowIndex), String(body.userId || ''));
        return jsonResponse_({ ok: true, data: { deleted: true, rowIndex: deletedRowIndex } });
      }

      case 'readAccessDefaults':
        return jsonResponse_({ ok: true, data: readAccessDefaults_(ss) });

      case 'writeAccessDefaults':
        writeAccessDefaults_(ss, body.rows);
        return jsonResponse_({ ok: true, data: { updated: true } });

      default:
        throw new Error('Unsupported action: ' + action);
    }
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  } finally {
    if (lock) {
      try {
        lock.releaseLock();
      } catch (_) {}
    }
  }
}

/**
 * Manual utility callable directly from the Apps Script editor to prepare tabs and headers.
 */
function initializePortalSheets() {
  var ss = SpreadsheetApp.openById(DEFAULT_SPREADSHEET_ID);
  initializeSheetsInternal_(ss, DEFAULT_USERS_SHEET, 'apps_script_setup');
}

function syncAll_(ss, usersSheetName) {
  var inspection = inspectDatabase_(ss, usersSheetName);
  var users = inspection.hasUsersSheet ? readUsers_(ss, usersSheetName) : [];
  var defaults = inspection.hasDefaultsSheet ? readAccessDefaults_(ss) : [];
  return {
    inspection: inspection,
    users: users,
    defaults: defaults
  };
}

function inspectDatabase_(ss, usersSheetName) {
  var sheetTitles = ss.getSheets().map(function (s) { return s.getName(); });
  return {
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    sheetTitles: sheetTitles,
    hasUsersSheet: sheetTitles.indexOf(usersSheetName) !== -1,
    hasDefaultsSheet: sheetTitles.indexOf(DEFAULTS_SHEET) !== -1
  };
}

function initializeSheetsInternal_(ss, usersSheetName, updatedBy) {
  var usersSheet = ss.getSheetByName(usersSheetName);
  if (!usersSheet) {
    usersSheet = ss.insertSheet(usersSheetName);
    usersSheet.setFrozenRows(1);
  }
  if (usersSheet.getLastRow() === 0) {
    usersSheet.getRange(1, 1, 1, USERS_HEADERS.length).setValues([USERS_HEADERS]);
  }

  var defaultsSheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!defaultsSheet) {
    defaultsSheet = ss.insertSheet(DEFAULTS_SHEET);
    defaultsSheet.setFrozenRows(1);
  }
  if (defaultsSheet.getLastRow() < 2) {
    var now = new Date().toISOString();
    var rows = [DEFAULTS_HEADERS].concat(
      INITIAL_DEFAULTS.map(function (entry) {
        return [entry[0], entry[1], now, updatedBy];
      })
    );
    defaultsSheet.getRange(1, 1, rows.length, DEFAULTS_HEADERS.length).setValues(rows);
  }
}

function readUsers_(ss, usersSheetName) {
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, USERS_HEADERS.length).getValues();
  return values.map(function (row) {
    return row.map(function (cell) {
      return cell === null || cell === undefined ? '' : String(cell);
    });
  });
}

function createUser_(ss, usersSheetName, row) {
  if (!Array.isArray(row) || row.length !== USERS_HEADERS.length) {
    throw new Error('User row must contain exactly ' + USERS_HEADERS.length + ' columns.');
  }
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) {
    initializeSheetsInternal_(ss, usersSheetName, 'apps_script_auto');
    sheet = ss.getSheetByName(usersSheetName);
  }
  var nextRow = Math.max(sheet.getLastRow() + 1, 2);
  sheet.getRange(nextRow, 1, 1, USERS_HEADERS.length).setValues([row.map(sanitizeCell_)]);
  return nextRow;
}

function updateUser_(ss, usersSheetName, rowIndex, userId, row) {
  if (!Array.isArray(row) || row.length !== USERS_HEADERS.length) {
    throw new Error('Invalid user row payload.');
  }
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');

  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  sheet.getRange(resolvedRow, 1, 1, USERS_HEADERS.length).setValues([row.map(sanitizeCell_)]);
  return resolvedRow;
}

function deleteUser_(ss, usersSheetName, rowIndex, userId) {
  var sheet = ss.getSheetByName(usersSheetName);
  if (!sheet) throw new Error('Users sheet does not exist.');
  var resolvedRow = resolveRowIndex_(sheet, rowIndex, userId);
  sheet.deleteRow(resolvedRow);
  return resolvedRow;
}

function resolveRowIndex_(sheet, rowIndex, userId) {
  var lastRow = sheet.getLastRow();
  if (rowIndex >= 2 && rowIndex <= lastRow) {
    var existingId = String(sheet.getRange(rowIndex, 1).getValue() || '');
    if (!userId || existingId === userId) {
      return rowIndex;
    }
  }
  if (userId && lastRow >= 2) {
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === userId) {
        return i + 2;
      }
    }
  }
  throw new Error('Target user row could not be located in sheet.');
}

function readAccessDefaults_(ss) {
  var sheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, DEFAULTS_HEADERS.length).getValues();
  return values.map(function (row) {
    return row.map(function (cell) {
      return cell === null || cell === undefined ? '' : String(cell);
    });
  });
}

function writeAccessDefaults_(ss, rows) {
  if (!Array.isArray(rows) || rows.length < 2) {
    throw new Error('Access level defaults payload is invalid.');
  }
  var sheet = ss.getSheetByName(DEFAULTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(DEFAULTS_SHEET);
    sheet.setFrozenRows(1);
  }
  var sanitized = rows.map(function (r) {
    return r.map(sanitizeCell_);
  });
  sheet.getRange(1, 1, sanitized.length, DEFAULTS_HEADERS.length).setValues(sanitized);
  var lastRow = sheet.getLastRow();
  if (lastRow > sanitized.length) {
    sheet.getRange(sanitized.length + 1, 1, lastRow - sanitized.length, DEFAULTS_HEADERS.length).clearContent();
  }
}

/**
 * Generates a salted SHA-256 hash compatible with the portal verifier (`sha256$<saltHex>$<hashHex>`).
 * Use when seeding accounts directly inside Apps Script.
 */
function hashPasswordSaltedSha256(plainPassword) {
  var salt = Utilities.getUuid().replace(/-/g, '');
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    salt + ':' + plainPassword,
    Utilities.Charset.UTF_8
  );
  var hex = bytes
    .map(function (b) {
      var v = b < 0 ? b + 256 : b;
      return ('0' + v.toString(16)).slice(-2);
    })
    .join('');
  return 'sha256$' + salt + '$' + hex;
}

function sanitizeCell_(value) {
  var s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
