import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { registerModalBackLayer } from "../native/bridge";

/**
 * 底部弹层打开期间向原生声明接管返回，捕获阶段拦截 liuli:back 优先关闭弹层。
 */
export function useSheetDismiss(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const release = registerModalBackLayer();
    const onBack = (event: Event) => {
      event.stopImmediatePropagation();
      onCloseRef.current();
    };
    window.addEventListener("liuli:back", onBack, { capture: true });
    return () => {
      window.removeEventListener("liuli:back", onBack, { capture: true });
      release();
    };
  }, [open]);
}

export function SectionCard({ title, action, children, className = "", onClick }: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <section
      className={`section-card ${className}`}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      } : undefined}
    >
      {title ? <header className="section-card__header"><h2>{title}</h2>{action}</header> : null}
      {children}
    </section>
  );
}

export function Metric({ label, value, tone = "neutral" }: { label: string; value: ReactNode; tone?: "neutral" | "up" | "down" }) {
  return <div className={`metric metric--${tone}`}><span>{label}</span><strong>{value}</strong></div>;
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  return <div className="empty-state"><strong>{title}</strong>{detail ? <span>{detail}</span> : null}</div>;
}

export function ErrorState({ message = "加载失败", onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div className="empty-state empty-state--error">
      <strong>{message}</strong>
      {onRetry ? <button type="button" className="text-button" onClick={onRetry}><RefreshCw size={15} />重试</button> : null}
    </div>
  );
}

export function LoadingState() {
  return <div className="skeleton-list" aria-label="加载中"><i /><i /><i /></div>;
}

export function FloatingAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="floating-button" type="button" data-swipe-ignore="true" onClick={onClick}>
      <span className="floating-button__surface">
        <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
        <span>{label}</span>
      </span>
    </button>
  );
}

export function ListRow({ title, meta, trailing, onClick }: {
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
}) {
  const content = <><div className="list-row__body"><strong>{title}</strong>{meta ? <span>{meta}</span> : null}</div>{trailing ?? (onClick ? <ChevronRight size={17} /> : null)}</>;
  return onClick
    ? <button type="button" className="list-row" onClick={onClick}>{content}</button>
    : <div className="list-row">{content}</div>;
}
