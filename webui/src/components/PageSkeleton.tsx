/**
 * Fallback shown while a lazily imported page is still loading. Kept outside every page module
 * so it can render before the chunk arrives.
 */
export function PageSkeleton({ cards = 6 }: { cards?: number }) {
  return (
    <div className="settings-page">
      <header className="settings-topbar">
        <span className="settings-back" aria-hidden="true" />
        <div className="settings-heading">
          <span className="skel-bar skel-bar-title" aria-hidden="true" />
          <span className="skel-bar skel-bar-sub" aria-hidden="true" />
        </div>
      </header>
      <main className="settings-main">
        <div className="auto-skeleton-grid" aria-hidden="true">
          {Array.from({ length: cards }).map((_, index) => (
            <div className="auto-skeleton" key={index} />
          ))}
        </div>
      </main>
    </div>
  );
}
