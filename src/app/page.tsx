"use client";

import dynamic from "next/dynamic";

/**
 * Flow Studio SPA host.
 *
 * The whole product is a client-rendered single-page app (hash routing —
 * every view lives under this single Next.js route). SSR is disabled for the
 * app surface because the SPA manages window-dependent state at module scope
 * (theme, auth session, xyflow canvas).
 */
const App = dynamic(() => import("@/App").then((m) => m.default), {
  ssr: false,
  loading: () => (
    <div className="fs-canvas min-h-screen flex items-center justify-center text-sm text-slate-600 dark:text-slate-300">
      Loading Flow Studio...
    </div>
  ),
});

export default function Page() {
  return <App />;
}
