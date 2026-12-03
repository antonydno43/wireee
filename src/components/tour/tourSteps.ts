export type TourSection = 'Main Navigation' | 'Workflow Editor';

export interface GuidedTourStep {
  id: string;
  section: TourSection;
  routeGroup: 'shell' | 'editor';
  title: string;
  description: string;
  targetSelector: string;
  mobileFallbackSelector?: string;
  preferredPlacement: 'right' | 'bottom' | 'left' | 'top';
}

export const GUIDED_TOUR_STEPS: GuidedTourStep[] = [
  {
    id: 'nav-sidebar',
    section: 'Main Navigation',
    routeGroup: 'shell',
    title: 'Workspace Sidebar',
    description:
      'Navigate across your Dashboard metrics, Workflows, Execution logs, Templates, Connections, Schedules, Billing, and Account Settings from one place.',
    targetSelector: '[data-tour="nav-sidebar"]',
    mobileFallbackSelector: '[data-tour="mobile-menu-btn"]',
    preferredPlacement: 'right',
  },
  {
    id: 'global-search',
    section: 'Main Navigation',
    routeGroup: 'shell',
    title: 'Global Quick Search',
    description:
      'Press Cmd+K (or Ctrl+K) anywhere in the navbar to search and jump straight to any workflow, saved connection, or execution log.',
    targetSelector: '[data-tour="global-search"]',
    preferredPlacement: 'bottom',
  },
  {
    id: 'nav-workflows',
    section: 'Main Navigation',
    routeGroup: 'shell',
    title: 'Workflows & Templates',
    description:
      'Create custom automations from scratch, organize them into folders, or launch pre-wired templates ready for live execution.',
    targetSelector: '[data-tour="nav-workflows"]',
    mobileFallbackSelector: '[data-tour="mobile-menu-btn"]',
    preferredPlacement: 'right',
  },
  {
    id: 'nav-connections',
    section: 'Main Navigation',
    routeGroup: 'shell',
    title: 'Encrypted Connections & Schedules',
    description:
      'Store API tokens and OAuth2 credentials securely in your workspace vault, and automate recurring runs with cron schedules.',
    targetSelector: '[data-tour="nav-connections"]',
    mobileFallbackSelector: '[data-tour="mobile-menu-btn"]',
    preferredPlacement: 'right',
  },
  {
    id: 'editor-catalog',
    section: 'Workflow Editor',
    routeGroup: 'editor',
    title: 'Node Catalog',
    description:
      'Browse 40+ triggers, HTTP actions, branching controls, data transforms, and integrations. Drag or click any node to place it on the canvas.',
    targetSelector: '[data-tour="editor-catalog"]',
    mobileFallbackSelector: '[data-tour="editor-catalog-toggle"]',
    preferredPlacement: 'right',
  },
  {
    id: 'editor-canvas',
    section: 'Workflow Editor',
    routeGroup: 'editor',
    title: 'Visual Flow Canvas',
    description:
      'Connect output ports to input ports to define execution order, route conditional True/False or Switch branches, and pan or zoom freely.',
    targetSelector: '[data-tour="editor-canvas"]',
    preferredPlacement: 'bottom',
  },
  {
    id: 'editor-inspector',
    section: 'Workflow Editor',
    routeGroup: 'editor',
    title: 'Node Configuration & Expressions',
    description:
      'Select any node to edit parameters, bind encrypted credentials, and map upstream values with {{nodes.step.output}} expressions.',
    targetSelector: '[data-tour="editor-inspector"]',
    mobileFallbackSelector: '[data-tour="editor-inspector-toggle"]',
    preferredPlacement: 'left',
  },
  {
    id: 'editor-test-btn',
    section: 'Workflow Editor',
    routeGroup: 'editor',
    title: 'Test, Validate & Activate',
    description:
      'Run a live draft test to inspect step-by-step inputs, outputs, and logs below, then activate your workflow for webhooks or schedules.',
    targetSelector: '[data-tour="editor-test-btn"]',
    preferredPlacement: 'bottom',
  },
];

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function isEditorPath(pathname: string): boolean {
  return /^\/workflows\/[^/]+\/editor$/.test(pathname);
}

export function computePopoverPosition(
  targetRect: RectLike | null,
  viewport: { width: number; height: number },
  popoverSize: { width: number; height: number },
  preferredPlacement: 'right' | 'bottom' | 'left' | 'top' = 'bottom'
): { left: number; top: number } {
  const margin = 16;
  const gap = 14;
  const maxLeft = Math.max(margin, viewport.width - popoverSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - popoverSize.height - margin);

  if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0) {
    return {
      left: Math.round(Math.max(margin, (viewport.width - popoverSize.width) / 2)),
      top: Math.round(Math.max(margin, (viewport.height - popoverSize.height) / 2)),
    };
  }

  let left = targetRect.left;
  let top = targetRect.bottom + gap;

  const fitsRight = targetRect.right + gap + popoverSize.width <= viewport.width - margin;
  const fitsLeft = targetRect.left - gap - popoverSize.width >= margin;
  const fitsBottom = targetRect.bottom + gap + popoverSize.height <= viewport.height - margin;
  const fitsTop = targetRect.top - gap - popoverSize.height >= margin;

  if (preferredPlacement === 'right' && fitsRight) {
    left = targetRect.right + gap;
    top = targetRect.top + (targetRect.height - popoverSize.height) / 2;
  } else if (preferredPlacement === 'left' && fitsLeft) {
    left = targetRect.left - gap - popoverSize.width;
    top = targetRect.top + (targetRect.height - popoverSize.height) / 2;
  } else if (preferredPlacement === 'top' && fitsTop) {
    left = targetRect.left + (targetRect.width - popoverSize.width) / 2;
    top = targetRect.top - gap - popoverSize.height;
  } else if (preferredPlacement === 'bottom' && fitsBottom) {
    left = targetRect.left + (targetRect.width - popoverSize.width) / 2;
    top = targetRect.bottom + gap;
  } else if (fitsBottom) {
    left = targetRect.left + (targetRect.width - popoverSize.width) / 2;
    top = targetRect.bottom + gap;
  } else if (fitsTop) {
    left = targetRect.left + (targetRect.width - popoverSize.width) / 2;
    top = targetRect.top - gap - popoverSize.height;
  } else if (fitsRight) {
    left = targetRect.right + gap;
    top = targetRect.top + (targetRect.height - popoverSize.height) / 2;
  } else if (fitsLeft) {
    left = targetRect.left - gap - popoverSize.width;
    top = targetRect.top + (targetRect.height - popoverSize.height) / 2;
  } else {
    // Target fills most of viewport (e.g. canvas): anchor neatly inside bottom-left/center
    left = targetRect.left + 20;
    top = targetRect.bottom - popoverSize.height - 20;
  }

  return {
    left: Math.round(Math.min(Math.max(margin, left), maxLeft)),
    top: Math.round(Math.min(Math.max(margin, top), maxTop)),
  };
}
