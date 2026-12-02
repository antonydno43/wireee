import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Compass, X } from 'lucide-react';
import { WORKFLOW_TEMPLATES } from '../../core/templates';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import {
  computePopoverPosition,
  GUIDED_TOUR_STEPS,
  isEditorPath,
  type RectLike,
} from './tourSteps';

function findVisibleTarget(selector: string, fallbackSelector?: string): RectLike | null {
  const check = (sel?: string): RectLike | null => {
    if (!sel) return null;
    const el = document.querySelector(sel) as HTMLElement | null;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // Clamp spotlight rect slightly inside viewport bounds for large panes
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(4, rect.left);
    const top = Math.max(4, rect.top);
    const right = Math.min(vw - 4, rect.right);
    const bottom = Math.min(vh - 4, rect.bottom);
    if (right - left <= 0 || bottom - top <= 0) return null;
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    };
  };

  return check(selector) || check(fallbackSelector);
}

export function GuidedTourOverlay() {
  const { pathname, navigate } = useRouter();
  const {
    user,
    authChecked,
    tourOpen,
    tourStepIndex,
    tourSessionDismissed,
    startTour,
    setTourStep,
    closeTour,
    addToast,
  } = useAppStore();

  const [targetRect, setTargetRect] = useState<RectLike | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [popoverHeight, setPopoverHeight] = useState(250);

  const popoverRef = useRef<HTMLDivElement>(null);
  const maskId = useId();
  const titleId = useId();
  const descId = useId();

  const clampedIndex = Math.min(Math.max(0, tourStepIndex), GUIDED_TOUR_STEPS.length - 1);
  const currentStep = GUIDED_TOUR_STEPS[clampedIndex];

  // Auto-launch once for brand-new workspaces that haven't completed the tour
  useEffect(() => {
    if (!authChecked || !user) return;
    if (tourOpen || tourSessionDismissed) return;
    if (typeof window !== 'undefined' && window.location.search.includes('autostart=1')) {
      return;
    }
    const isAuthRoute =
      pathname === '/' ||
      pathname === '/login' ||
      pathname === '/signup' ||
      pathname === '/forgot-password' ||
      pathname === '/reset-password';
    if (isAuthRoute) return;

    if (user.workspace?.guided_tour_completed === false) {
      startTour(isEditorPath(pathname) ? 4 : 0);
    }
  }, [authChecked, user, pathname, tourOpen, tourSessionDismissed, startTour]);

  const measureTarget = useCallback(() => {
    if (!tourOpen || !currentStep) {
      setTargetRect(null);
      return;
    }
    setViewport({ width: window.innerWidth, height: window.innerHeight });
    const rect = findVisibleTarget(currentStep.targetSelector, currentStep.mobileFallbackSelector);
    setTargetRect(rect);
    if (popoverRef.current) {
      const box = popoverRef.current.getBoundingClientRect();
      if (box.height > 0) setPopoverHeight(box.height);
    }
  }, [tourOpen, currentStep]);

  // Measure target continuously during step changes, route loads, and window resize
  useEffect(() => {
    if (!tourOpen) return;
    measureTarget();
    const raf = window.requestAnimationFrame(measureTarget);
    const interval = window.setInterval(measureTarget, 220);

    const onResize = () => measureTarget();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearInterval(interval);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
    };
  }, [tourOpen, currentStep, pathname, measureTarget]);

  const ensureRouteForStep = useCallback(
    async (nextIndex: number) => {
      const step = GUIDED_TOUR_STEPS[nextIndex];
      if (!step) return;

      if (step.routeGroup === 'shell' && isEditorPath(pathname)) {
        setTransitioning(true);
        navigate('/dashboard');
        setTourStep(nextIndex);
        window.setTimeout(() => setTransitioning(false), 180);
        return;
      }

      if (step.routeGroup === 'editor' && !isEditorPath(pathname)) {
        setTransitioning(true);
        try {
          const list = await apiFetch<{ workflows: Array<{ id: string }> }>('/api/workflows');
          let targetWorkflowId = list.workflows?.[0]?.id;
          if (!targetWorkflowId) {
            const tpl = WORKFLOW_TEMPLATES[0];
            const created = await apiFetch<{ id: string }>('/api/workflows', {
              method: 'POST',
              body: JSON.stringify({
                name: tpl ? tpl.name : 'Getting Started Flow',
                description: tpl ? tpl.description : 'Starter workflow for guided tour',
                graph: tpl?.graph,
              }),
            });
            targetWorkflowId = created.id;
          }
          navigate(`/workflows/${targetWorkflowId}/editor`);
          setTourStep(nextIndex);
        } catch (err) {
          addToast({
            type: 'error',
            title: 'Could not open workflow editor',
            message: err instanceof Error ? err.message : 'Please open a workflow manually.',
          });
        } finally {
          window.setTimeout(() => setTransitioning(false), 260);
        }
        return;
      }

      setTourStep(nextIndex);
    },
    [pathname, navigate, setTourStep, addToast]
  );

  const handleNext = useCallback(() => {
    if (transitioning) return;
    if (clampedIndex >= GUIDED_TOUR_STEPS.length - 1) {
      closeTour(true);
    } else {
      void ensureRouteForStep(clampedIndex + 1);
    }
  }, [transitioning, clampedIndex, closeTour, ensureRouteForStep]);

  const handlePrev = useCallback(() => {
    if (transitioning || clampedIndex <= 0) return;
    void ensureRouteForStep(clampedIndex - 1);
  }, [transitioning, clampedIndex, ensureRouteForStep]);

  // Keyboard shortcuts while tour is active
  useEffect(() => {
    if (!tourOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (e.key === 'Escape') {
        e.preventDefault();
        closeTour(true);
      } else if (!inInput && e.key === 'ArrowRight') {
        e.preventDefault();
        handleNext();
      } else if (!inInput && e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tourOpen, closeTour, handleNext, handlePrev]);

  const popoverWidth = Math.min(360, Math.max(280, viewport.width - 32));
  const popoverPosition = useMemo(
    () =>
      computePopoverPosition(
        targetRect,
        viewport,
        { width: popoverWidth, height: popoverHeight },
        currentStep?.preferredPlacement || 'bottom'
      ),
    [targetRect, viewport, popoverWidth, popoverHeight, currentStep]
  );

  if (!tourOpen || !user || !currentStep) {
    return null;
  }

  const padding = 6;
  const spotlight = targetRect
    ? {
        x: Math.max(2, targetRect.left - padding),
        y: Math.max(2, targetRect.top - padding),
        width: Math.min(viewport.width - 4, targetRect.width + padding * 2),
        height: Math.min(viewport.height - 4, targetRect.height + padding * 2),
      }
    : null;

  const isLast = clampedIndex === GUIDED_TOUR_STEPS.length - 1;

  return (
    <div
      data-testid="guided-tour-overlay"
      className="fixed inset-0 z-[60] pointer-events-none"
      aria-live="polite"
    >
      {/* Dimmed backdrop with dynamic spotlight cutout */}
      <svg
        className="fixed inset-0 w-full h-full pointer-events-auto"
        width={viewport.width}
        height={viewport.height}
        onClick={() => closeTour(true)}
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width={viewport.width} height={viewport.height} fill="white" />
            {spotlight && (
              <rect
                x={spotlight.x}
                y={spotlight.y}
                width={spotlight.width}
                height={spotlight.height}
                rx="10"
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width={viewport.width}
          height={viewport.height}
          fill="rgba(15, 23, 42, 0.56)"
          mask={`url(#${maskId})`}
        />
      </svg>

      {/* Highlight border ring around active target */}
      {spotlight && (
        <div
          aria-hidden="true"
          style={{
            left: spotlight.x,
            top: spotlight.y,
            width: spotlight.width,
            height: spotlight.height,
          }}
          className="fixed rounded-[10px] ring-2 ring-[#2563EB] dark:ring-[#60A5FA] shadow-[0_0_0_4px_rgba(37,99,235,0.18)] pointer-events-none transition-all duration-150"
        />
      )}

      {/* Guided Tour Dialog Card */}
      <div
        ref={popoverRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        style={{
          left: popoverPosition.left,
          top: popoverPosition.top,
          width: popoverWidth,
        }}
        className="fixed pointer-events-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] text-[#202A3B] dark:text-[#F3F4F6] shadow-2xl p-5 transition-all duration-150"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA]">
              <Compass className="w-3.5 h-3.5 shrink-0" />
              <span>Getting Started</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-500 dark:text-slate-400">{currentStep.section}</span>
            </div>
            <h2
              id={titleId}
              className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 mt-1"
            >
              {currentStep.title}
            </h2>
          </div>

          <button
            type="button"
            onClick={() => closeTour(true)}
            aria-label="Skip guided tour"
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p
          id={descId}
          className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 mt-2.5"
        >
          {transitioning ? 'Opening workspace view...' : currentStep.description}
        </p>

        {/* Step Indicators */}
        <div className="flex items-center justify-between gap-2 mt-4 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-1.5" role="group" aria-label="Tour steps">
            {GUIDED_TOUR_STEPS.map((s, idx) => {
              const active = idx === clampedIndex;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void ensureRouteForStep(idx)}
                  aria-label={`Go to step ${idx + 1}: ${s.title}`}
                  aria-current={active ? 'step' : undefined}
                  className={`h-1.5 rounded-full transition-all ${
                    active
                      ? 'w-5 bg-[#2563EB] dark:bg-[#60A5FA]'
                      : idx < clampedIndex
                        ? 'w-2 bg-blue-300 dark:bg-blue-700'
                        : 'w-2 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300'
                  }`}
                />
              );
            })}
          </div>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
            Step {clampedIndex + 1} of {GUIDED_TOUR_STEPS.length}
          </span>
        </div>

        {/* Navigation Controls */}
        <div className="flex items-center justify-between gap-2 mt-4">
          <button
            type="button"
            onClick={() => closeTour(true)}
            className="px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-lg whitespace-nowrap"
          >
            Skip tour
          </button>

          <div className="flex items-center gap-2">
            {clampedIndex > 0 && (
              <button
                type="button"
                onClick={handlePrev}
                disabled={transitioning}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleNext}
              disabled={transitioning}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white disabled:opacity-60 whitespace-nowrap"
            >
              {isLast ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Finish Tour</span>
                </>
              ) : (
                <>
                  <span>Next</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
