// The close control of a side panel (問 AI, 活動): the same × with its own name on both (ASK-UI-074).
export function PanelClose({ label, onClose, className = "" }: { label: string; onClose: () => void; className?: string }) {
  return (
    <button type="button" className={`panel-close icon-button ${className}`.trim()} aria-label={label} title={label} onClick={onClose}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}
