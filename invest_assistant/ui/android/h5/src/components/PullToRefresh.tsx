import { RefreshCw } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useRef,
  useState
} from "react";

const TRIGGER_DISTANCE = 64;
const MAX_DISTANCE = 88;
const INDICATOR_HEIGHT = 40;
const AXIS_LOCK_DISTANCE = 8;
const VERTICAL_BIAS = 1.2;
const ERROR_DURATION = 1200;
// 和横滑一个约定：可点区域照样能起手，点还是拉交给轴锁判，
// 拉出来之后再把那一次误触的点击吃掉。只有自己要吃掉纵向拖拽的元素才退出。
const INTERACTIVE_TARGETS = "input, textarea, select, [contenteditable], [data-swipe-ignore=\"true\"]";

type PullStatus = "idle" | "pulling" | "ready" | "refreshing" | "error";
type GestureAxis = "pending" | "vertical" | "horizontal";

export type PullToRefreshProps = {
  children: ReactNode;
  onRefresh: () => Promise<unknown>;
  disabled?: boolean;
  ariaLabel?: string;
};

function isDocumentAtTop() {
  return window.scrollY <= 0
    && document.documentElement.scrollTop <= 0
    && document.body.scrollTop <= 0;
}

function isIgnoredTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE_TARGETS));
}

export function PullToRefresh({
  children,
  onRefresh,
  disabled = false,
  ariaLabel = "下拉刷新"
}: PullToRefreshProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onRefreshRef = useRef(onRefresh);
  const disabledRef = useRef(disabled);
  const statusRef = useRef<PullStatus>("idle");
  const dragFrameRef = useRef<number | null>(null);
  const pendingDistanceRef = useRef<number | null>(null);
  const gestureRef = useRef({
    tracking: false,
    axis: "pending" as GestureAxis,
    startX: 0,
    startY: 0,
    deltaY: 0
  });
  const errorTimerRef = useRef<number | null>(null);
  // 只记手势起手落在哪个元素上：要吃掉的是这一次下拉自己带出来的那个点击，
  // 不是下拉之后用户另外点的任何东西，所以不能用时间窗一刀切。
  const pullStartTarget = useRef<Element | null>(null);
  const suppressClickFor = useRef<Element | null>(null);
  const mountedRef = useRef(true);
  const [status, setStatus] = useState<PullStatus>("idle");

  onRefreshRef.current = onRefresh;
  disabledRef.current = disabled;
  statusRef.current = status;

  useEffect(() => {
    mountedRef.current = true;
    const root = rootRef.current;
    if (!root) return;
    // 组件本身只有内容那么高，内容少时下半屏拉不动；手势改挂到撑满一屏的页面内容区上。
    // 横滑分页里相邻页也挂着各自的实例，不在当前页的不接手。
    const surface = root.closest<HTMLElement>(".mobile-page-frame__content") ?? root;
    const isOnCurrentPage = () => !root.closest(".horizontal-tab-pager__page--off");

    // 拖拽位移直接写到指示器与内容层的 transform，不走父级 CSS 变量和 React state，
    // 避免长列表每一帧整棵子树重算样式和重渲染。
    const writeDistance = (px: number, animate = false) => {
      const y = Math.round(px * 100) / 100;
      const transition = animate ? "transform 180ms cubic-bezier(.2, .8, .2, 1)" : "none";
      if (indicatorRef.current) {
        indicatorRef.current.style.transition = transition;
        indicatorRef.current.style.transform = `translate3d(0, ${y - INDICATOR_HEIGHT}px, 0)`;
      }
      if (contentRef.current) {
        contentRef.current.style.transition = transition;
        contentRef.current.style.transform = `translate3d(0, ${y}px, 0)`;
      }
    };

    const cancelDragFrame = () => {
      if (dragFrameRef.current !== null) {
        window.cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
      pendingDistanceRef.current = null;
    };

    const queueDistance = (px: number) => {
      pendingDistanceRef.current = px;
      if (dragFrameRef.current !== null) return;
      dragFrameRef.current = window.requestAnimationFrame(() => {
        dragFrameRef.current = null;
        if (pendingDistanceRef.current === null) return;
        const next = pendingDistanceRef.current;
        pendingDistanceRef.current = null;
        writeDistance(next);
      });
    };

    const updateStatus = (next: PullStatus) => {
      if (statusRef.current === next) return;
      statusRef.current = next;
      setStatus(next);
    };

    const resetGesture = () => {
      gestureRef.current = {
        tracking: false,
        axis: "pending",
        startX: 0,
        startY: 0,
        deltaY: 0
      };
    };

    const settleToIdle = () => {
      cancelDragFrame();
      updateStatus("idle");
      writeDistance(0, true);
    };

    const refresh = async () => {
      cancelDragFrame();
      updateStatus("refreshing");
      writeDistance(INDICATOR_HEIGHT, true);
      try {
        await onRefreshRef.current();
        if (mountedRef.current) settleToIdle();
      } catch {
        if (!mountedRef.current) return;
        updateStatus("error");
        writeDistance(INDICATOR_HEIGHT, true);
        errorTimerRef.current = window.setTimeout(settleToIdle, ERROR_DURATION);
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      if (
        disabledRef.current
        || statusRef.current !== "idle"
        || !isOnCurrentPage()
        || !isDocumentAtTop()
        || isIgnoredTarget(event.target)
        || event.touches.length !== 1
      ) {
        resetGesture();
        return;
      }
      const touch = event.touches[0];
      pullStartTarget.current = event.target instanceof Element ? event.target : null;
      suppressClickFor.current = null;
      gestureRef.current = {
        tracking: true,
        axis: "pending",
        startX: touch.clientX,
        startY: touch.clientY,
        deltaY: 0
      };
    };

    const onTouchMove = (event: TouchEvent) => {
      const gesture = gestureRef.current;
      if (!gesture.tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const deltaX = touch.clientX - gesture.startX;
      const deltaY = touch.clientY - gesture.startY;
      gesture.deltaY = deltaY;

      if (gesture.axis === "pending") {
        if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < AXIS_LOCK_DISTANCE) return;
        gesture.axis = deltaY > 0 && Math.abs(deltaY) > Math.abs(deltaX) * VERTICAL_BIAS
          ? "vertical"
          : "horizontal";
      }
      if (gesture.axis !== "vertical") return;

      event.preventDefault();
      suppressClickFor.current = pullStartTarget.current;
      const resistedDistance = Math.min(MAX_DISTANCE, Math.max(0, deltaY) * 0.55);
      queueDistance(resistedDistance);
      updateStatus(deltaY >= TRIGGER_DISTANCE ? "ready" : "pulling");
    };

    const onTouchEnd = () => {
      const gesture = gestureRef.current;
      const shouldRefresh = gesture.tracking
        && gesture.axis === "vertical"
        && gesture.deltaY >= TRIGGER_DISTANCE;
      resetGesture();
      if (shouldRefresh) {
        void refresh();
      } else if (statusRef.current === "pulling" || statusRef.current === "ready") {
        settleToIdle();
      }
    };

    const onTouchCancel = () => {
      resetGesture();
      if (statusRef.current === "pulling" || statusRef.current === "ready") settleToIdle();
    };

    // 起手点可能在组件外的页面空白或别的元素上，误触点击也要在同一个范围里吃掉
    const onClickCapture = (event: MouseEvent) => {
      const origin = suppressClickFor.current;
      suppressClickFor.current = null;
      if (!origin || !(event.target instanceof Node) || !event.target.contains(origin)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    writeDistance(0);
    surface.addEventListener("touchstart", onTouchStart, { passive: true });
    surface.addEventListener("touchmove", onTouchMove, { passive: false });
    surface.addEventListener("touchend", onTouchEnd);
    surface.addEventListener("touchcancel", onTouchCancel);
    surface.addEventListener("click", onClickCapture, true);
    return () => {
      mountedRef.current = false;
      cancelDragFrame();
      surface.removeEventListener("touchstart", onTouchStart);
      surface.removeEventListener("touchmove", onTouchMove);
      surface.removeEventListener("touchend", onTouchEnd);
      surface.removeEventListener("touchcancel", onTouchCancel);
      surface.removeEventListener("click", onClickCapture, true);
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
    };
  }, []);

  const message = status === "ready"
    ? "释放刷新"
    : status === "refreshing"
      ? "正在刷新"
      : status === "error"
        ? "刷新失败，请重试"
        : status === "pulling"
          ? "下拉刷新"
          : "";

  return (
    <div
      ref={rootRef}
      className={`pull-to-refresh pull-to-refresh--${status}`}
      aria-label={ariaLabel}
    >
      <div ref={indicatorRef} className="pull-to-refresh__indicator" role="status" aria-live="polite">
        {status === "refreshing" ? <RefreshCw className="pull-to-refresh__spinner" size={15} /> : null}
        {message}
      </div>
      <div ref={contentRef} className="pull-to-refresh__content">{children}</div>
    </div>
  );
}
