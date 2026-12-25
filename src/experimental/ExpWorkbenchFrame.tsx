import { ReactNode } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';

export interface ExpGuidedStep {
  stepNumber: number;
  label: string;
  description?: string;
  state?: 'complete' | 'current' | 'upcoming';
}

interface ExpWorkbenchFrameProps {
  title: string;
  description: string;
  icon: ReactNode;
  badges?: Array<{
    label: string;
    tone?: 'neutral' | 'blue' | 'emerald' | 'amber';
  }>;
  headerActions?: ReactNode;
  guidedSteps?: ExpGuidedStep[];
  toolbar?: ReactNode;
  children: ReactNode;
}

const BADGE_STYLES: Record<'neutral' | 'blue' | 'emerald' | 'amber', string> = {
  neutral:
    'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200',
  blue: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-300',
  emerald:
    'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-300',
  amber:
    'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-300',
};

export function ExpWorkbenchFrame({
  title,
  description,
  icon,
  badges,
  headerActions,
  guidedSteps,
  toolbar,
  children,
}: ExpWorkbenchFrameProps) {
  return (
    <div className="space-y-4">
      {/* Standardized Workbench Header */}
      <div className="exp-workbench-banner exp-card px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
              {icon}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                  {title}
                </h1>
                {badges?.map((b, i) => (
                  <span
                    key={`${b.label}-${i}`}
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      BADGE_STYLES[b.tone || 'neutral']
                    }`}
                  >
                    {b.label}
                  </span>
                ))}
              </div>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 sm:text-[13px]">
                {description}
              </p>
            </div>
          </div>

          {headerActions && (
            <div className="flex flex-wrap items-center gap-2">{headerActions}</div>
          )}
        </div>

        {/* Optional Guided Workflow Stepper (e.g., Create RFP 5-step flow or CV & Releases milestones) */}
        {guidedSteps && guidedSteps.length > 0 && (
          <div className="mt-3.5 border-t border-slate-200 pt-3 dark:border-slate-700/80">
            <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {guidedSteps.map((s) => {
                const isCurrent = s.state === 'current';
                const isComplete = s.state === 'complete';
                return (
                  <li
                    key={s.stepNumber}
                    className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                      isCurrent
                        ? 'border-blue-300 bg-blue-50/70 text-blue-900 dark:border-blue-700/70 dark:bg-blue-950/40 dark:text-blue-200'
                        : isComplete
                        ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900 dark:border-emerald-800/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                        : 'border-slate-200 bg-slate-50/70 text-slate-600 dark:border-slate-700/70 dark:bg-slate-800/50 dark:text-slate-300'
                    }`}
                  >
                    <span className="mt-0.5 shrink-0">
                      {isComplete ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      ) : isCurrent ? (
                        <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-blue-700 font-mono text-[10px] font-bold text-white dark:bg-blue-500">
                          {s.stepNumber}
                        </span>
                      ) : (
                        <Circle className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold leading-tight">
                        {s.stepNumber}. {s.label}
                      </div>
                      {s.description && (
                        <div className="mt-0.5 text-[10.5px] opacity-80 leading-snug">
                          {s.description}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        {toolbar && (
          <div className="mt-3 border-t border-slate-200 pt-3 dark:border-slate-700/80">
            {toolbar}
          </div>
        )}
      </div>

      {/* Workbench Content Host */}
      <div className="exp-workbench-host min-w-0">{children}</div>
    </div>
  );
}
