// One empty state for every page that has nothing to show (UX audit 152, EMPTY-001): an icon, a title of one line,
// one sentence, at most one main action and one quieter one. What a page adds (related words, a card) comes below.
import type { ReactNode } from "react";
import { Button } from "./Button";
import { StudioIcon, type IconName } from "./StudioIcon";

type Act = { label: string; onClick: () => void };

export function EmptyState({ icon, title, body, action, secondary, children }: {
  icon: IconName;
  title: string;
  body?: string;
  action?: Act;
  secondary?: Act;
  children?: ReactNode;
}) {
  return (
    <div data-testid="empty-state" className="empty-state">
      <StudioIcon name={icon} size={48} />
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {action || secondary ? (
        <div className="empty-state-actions">
          {action ? <Button onClick={action.onClick}>{action.label}</Button> : null}
          {secondary ? <button type="button" className="empty-state-link" onClick={secondary.onClick}>{secondary.label}</button> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}
