import { CloseOutlined, CopyOutlined } from "@ant-design/icons";
import { Button, Segmented, Space, Typography, message } from "antd";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MarkdownViewer } from "./MarkdownViewer";

type FullScreenReaderProps = {
  open: boolean;
  title?: string | null;
  content?: string | null;
  isMarkdown?: boolean;
  loading?: boolean;
  emptyText?: string;
  onClose: () => void;
};

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

export function FullScreenReader({
  open,
  title,
  content,
  isMarkdown = true,
  loading = false,
  emptyText = "暂无内容",
  onClose
}: FullScreenReaderProps) {
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (open) setMode("rendered");
  }, [open, title, isMarkdown]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!open) return null;

  const hasContent = Boolean(content);
  const canSwitchMode = isMarkdown && hasContent && !loading;

  async function handleCopy() {
    if (!content) return;
    try {
      await copyText(content);
      message.success("已复制内容");
    } catch {
      message.error("复制失败");
    }
  }

  return createPortal(
    <div className="full-screen-reader-overlay">
      <div className="full-screen-reader-bar">
        <div className="full-screen-reader-bar-inner">
          <span className="full-screen-reader-title" title={title || undefined}>
            {title || "只读文件预览"}
          </span>
          <Space size={8}>
            {canSwitchMode ? (
              <Segmented
                size="small"
                value={mode}
                options={[
                  { label: "渲染", value: "rendered" },
                  { label: "源码", value: "source" }
                ]}
                onChange={(value) => setMode(value as "rendered" | "source")}
              />
            ) : null}
            {hasContent && !loading ? (
              <Button size="small" icon={<CopyOutlined />} onClick={() => void handleCopy()}>
                复制
              </Button>
            ) : null}
            <Button
              size="small"
              type="text"
              className="full-screen-reader-close-btn"
              icon={<CloseOutlined />}
              aria-label="关闭阅读器"
              onClick={onClose}
            />
          </Space>
        </div>
      </div>
      <div className="full-screen-reader-content">
        {loading ? (
          <Typography.Text type="secondary">读取中...</Typography.Text>
        ) : !hasContent ? (
          <Typography.Text type="secondary">{emptyText}</Typography.Text>
        ) : isMarkdown && mode === "rendered" ? (
          <MarkdownViewer content={content || ""} />
        ) : (
          <pre className="full-screen-reader-code">{content}</pre>
        )}
      </div>
    </div>,
    document.body
  );
}
