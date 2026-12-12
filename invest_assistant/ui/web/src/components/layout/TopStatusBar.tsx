import {
  DesktopOutlined,
  KeyOutlined,
  LogoutOutlined,
  MoonOutlined,
  ReloadOutlined,
  SearchOutlined,
  SunOutlined,
  UserOutlined
} from "@ant-design/icons";
import { AutoComplete, Button, Dropdown, Form, Input, Modal, Popover, Space, message } from "antd";
import type { AutoCompleteProps, MenuProps } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { changePassword, getMe, logout } from "../../api/auth";
import { tokenStorageKey } from "../../api/client";
import { listJobs, listRunRequests } from "../../api/jobs";
import { searchStockPool } from "../../api/stockAnalysis";
import { searchTracks } from "../../api/trackDiscovery";
import { useLiuliTheme, type ThemeMode } from "../../app/theme";
import type { JobConfig, JobRunRequest, StockPoolItem, Track, UserMe } from "../../types/api";
import { marketPhaseLabel } from "../../pages/track-discovery/sections/shared";
import { getTaskStatus, getTaskSummaryRows } from "./taskStatus";

const POLL_BUSY_MS = 3000;
const POLL_IDLE_MS = 15000;

type PasswordFormValues = {
  old_password: string;
  new_password: string;
  confirm_password: string;
};

type GlobalSearchOption = {
  value: string;
  label: JSX.Element;
  route: string;
};

function statusText(status?: string | null) {
  const labels: Record<string, string> = {
    active: "活跃",
    archived: "归档",
    candidate: "候选",
    focused: "重点",
    paused: "暂停",
    rejected: "排除",
    watching: "观察"
  };
  return status ? labels[status] || status : "-";
}

function stockOption(item: StockPoolItem): GlobalSearchOption {
  const title = [item.stock_name, item.stock_code].filter(Boolean).join(" ");
  const trackCount = item.tracks?.length || 0;
  return {
    value: `stock:${item.stock_id}`,
    route: `/stock-analysis/stocks/${item.stock_id}`,
    label: (
      <div className="global-search-option">
        <span className="global-search-option-type">标的</span>
        <span className="global-search-option-main">{title || `标的 ${item.stock_id}`}</span>
        <span className="global-search-option-meta">{statusText(item.status)} · {trackCount} 赛道</span>
      </div>
    )
  };
}

function trackOption(item: Track): GlobalSearchOption {
  return {
    value: `track:${item.id}`,
    route: `/track-discovery/tracks/${item.id}`,
    label: (
      <div className="global-search-option">
        <span className="global-search-option-type">赛道</span>
        <span className="global-search-option-main">{item.name}</span>
        <span className="global-search-option-meta">{statusText(item.status)}{item.market_phase ? ` · ${marketPhaseLabel(item.market_phase)}` : ""}</span>
      </div>
    )
  };
}

export function TopStatusBar() {
  const navigate = useNavigate();
  const { mode, setMode } = useLiuliTheme();
  const [jobs, setJobs] = useState<JobConfig[]>([]);
  const [requests, setRequests] = useState<JobRunRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserMe | null>(null);
  const [searchText, setSearchText] = useState("");
  const [searchOptions, setSearchOptions] = useState<AutoCompleteProps["options"]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [passwordForm] = Form.useForm<PasswordFormValues>();

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let timerId: number | undefined;

    function scheduleNext(busy: boolean) {
      if (!active) return;
      window.clearTimeout(timerId);
      if (document.hidden) return;
      timerId = window.setTimeout(() => {
        void refreshTaskStatus();
      }, busy ? POLL_BUSY_MS : POLL_IDLE_MS);
    }

    async function refreshTaskStatus() {
      if (inFlight) return;
      inFlight = true;
      let busy = false;
      try {
        const [nextJobs, nextRequests] = await Promise.all([listJobs(), listRunRequests({ limit: 50, offset: 0 })]);
        if (!active) return;
        setJobs(nextJobs);
        setRequests(nextRequests.items);
        busy =
          nextJobs.some((job) => job.last_status === "running") ||
          nextRequests.items.some((req) => req.status === "running" || req.status === "pending");
      } catch {
        if (!active) return;
      } finally {
        inFlight = false;
        if (active) {
          setLoading(false);
          scheduleNext(busy);
        }
      }
    }

    function handleVisibilityChange() {
      if (document.hidden) {
        window.clearTimeout(timerId);
      } else {
        void refreshTaskStatus();
      }
    }

    void refreshTaskStatus();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      active = false;
      window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const keyword = searchText.trim();
    if (!keyword) {
      setSearchOptions([]);
      setSearchLoading(false);
      return;
    }

    let active = true;
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const [stocks, tracks] = await Promise.all([searchStockPool(keyword), searchTracks(keyword)]);
        if (!active) return;
        const nextOptions: AutoCompleteProps["options"] = [];
        if (stocks.length) {
          nextOptions.push({ label: "标的池", options: stocks.map(stockOption) });
        }
        if (tracks.length) {
          nextOptions.push({ label: "赛道库", options: tracks.map(trackOption) });
        }
        setSearchOptions(nextOptions);
      } catch {
        if (active) setSearchOptions([]);
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchText]);

  useEffect(() => {
    let active = true;

    async function loadCurrentUser() {
      try {
        const user = await getMe();
        if (active) setCurrentUser(user);
      } catch {
        if (active) setCurrentUser(null);
      }
    }

    void loadCurrentUser();
    return () => {
      active = false;
    };
  }, []);

  const taskStatus = useMemo(() => getTaskStatus(jobs, requests, loading), [jobs, loading, requests]);
  // 状态词（异常 / 运行中…）单独着色，后面的任务名和时间保持次级灰
  const statusSplit = taskStatus.label.search(/[:·]/);
  const statusWord = statusSplit < 0 ? taskStatus.label : taskStatus.label.slice(0, statusSplit).trimEnd();
  const statusDetail = taskStatus.label.slice(statusWord.length);
  const isTaskRunning = statusWord === "运行中";

  const taskSummaryRows = useMemo(() => getTaskSummaryRows(jobs, requests), [jobs, requests]);

  const openJobCenter = useCallback(() => {
    setStatusPopoverOpen(false);
    navigate("/console", { state: { tab: "jobs" } });
  }, [navigate]);

  const userLabel = currentUser?.display_name || currentUser?.username || "用户";
  const userMenuItems: MenuProps["items"] = [
    { key: "change-password", icon: <KeyOutlined />, label: "修改密码" },
    { type: "divider" },
    { key: "logout", danger: true, icon: <LogoutOutlined />, label: "退出登录" }
  ];

  const themeMenuItems: MenuProps["items"] = [
    { key: "light", icon: <SunOutlined />, label: "浅色" },
    { key: "dark", icon: <MoonOutlined />, label: "深色" },
    { key: "system", icon: <DesktopOutlined />, label: "跟随系统" }
  ];
  const themeButtonIcon = mode === "system" ? <DesktopOutlined /> : mode === "dark" ? <MoonOutlined /> : <SunOutlined />;
  const themeButtonLabel = mode === "system" ? "跟随系统" : mode === "dark" ? "深色" : "浅色";

  function openPasswordModal() {
    passwordForm.resetFields();
    setPasswordOpen(true);
  }

  function closePasswordModal() {
    if (passwordLoading) return;
    setPasswordOpen(false);
    passwordForm.resetFields();
  }

  const handleUserMenuClick: MenuProps["onClick"] = ({ key }) => {
    if (key === "change-password") {
      openPasswordModal();
      return;
    }
    if (key === "logout") {
      void handleLogout();
    }
  };

  const handleThemeMenuClick: MenuProps["onClick"] = ({ key }) => {
    setMode(key as ThemeMode);
  };

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // Local token removal is the source of truth for this single-user Web session.
    } finally {
      window.localStorage.removeItem(tokenStorageKey);
      window.location.assign("/login");
    }
  }

  function handleSearchSelect(_value: string, option: unknown) {
    const route = (option as { route?: string }).route;
    if (!route) return;
    setSearchText("");
    setSearchOptions([]);
    navigate(route);
  }

  async function submitPasswordChange() {
    let values: PasswordFormValues;
    try {
      values = await passwordForm.validateFields();
    } catch {
      return;
    }

    setPasswordLoading(true);
    try {
      await changePassword({
        old_password: values.old_password,
        new_password: values.new_password
      });
      message.success("密码已修改");
      setPasswordOpen(false);
      passwordForm.resetFields();
    } catch {
      message.error("密码修改失败，请检查原密码");
    } finally {
      setPasswordLoading(false);
    }
  }

  const taskPopoverContent = (
    <div className="task-status-popover-body">
      <div className="task-status-popover-head">
        <span>{statusWord}</span>
        <button type="button" className="task-status-popover-link" onClick={openJobCenter}>
          任务中心 →
        </button>
      </div>
      {taskSummaryRows.length > 0 ? (
        <div className="task-status-popover-list">
          {taskSummaryRows.map((row) => (
            <div key={row.key} className="task-status-popover-row">
              <span className="task-status-popover-name">
                <i className={`is-${row.tone}`} aria-hidden="true" />
                <span>{row.name}</span>
              </span>
              <span className={`task-status-popover-meta is-${row.tone}`}>{row.meta}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="task-status-popover-empty">暂无最近任务记录</div>
      )}
    </div>
  );

  return (
    <>
      <div className="top-status-bar">
        <Space size={10} className="top-status-left">
          <AutoComplete
            className="global-search"
            popupClassName="global-search-popup"
            value={searchText}
            options={searchOptions}
            onChange={setSearchText}
            onSelect={handleSearchSelect}
            notFoundContent={searchText.trim() ? (searchLoading ? "搜索中…" : "未找到标的池或赛道库结果") : null}
          >
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索标的池 / 赛道库"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setSearchText("");
                  event.currentTarget.blur();
                }
              }}
            />
          </AutoComplete>
          <Popover
            trigger="hover"
            placement="bottomLeft"
            mouseEnterDelay={0.25}
            open={statusPopoverOpen}
            onOpenChange={setStatusPopoverOpen}
            content={taskPopoverContent}
          >
            <button
              type="button"
              className={`status-chip ${taskStatus.className}${isTaskRunning ? " is-running" : ""}`}
              onClick={openJobCenter}
            >
              <i aria-hidden="true" />
              <span className="status-chip-word">{statusWord}</span>
              {statusDetail ? <span className="status-chip-detail">{statusDetail}</span> : null}
            </button>
          </Popover>
        </Space>
        <Space size={6} className="top-status-right">
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{ items: themeMenuItems, selectedKeys: [mode], onClick: handleThemeMenuClick }}
          >
            <Button size="small" type="text" className="toolbar-button" icon={themeButtonIcon}>
              {themeButtonLabel}
            </Button>
          </Dropdown>
          <span className="toolbar-separator" />
          <Button size="small" type="text" className="toolbar-button" icon={<ReloadOutlined />} onClick={() => window.location.reload()}>
            刷新
          </Button>
          <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items: userMenuItems, onClick: handleUserMenuClick }}>
            <Button size="small" type="text" className="toolbar-button user-button" icon={<UserOutlined />}>
              {userLabel}
            </Button>
          </Dropdown>
        </Space>
      </div>
      <Modal
        title="修改密码"
        open={passwordOpen}
        onCancel={closePasswordModal}
        onOk={submitPasswordChange}
        confirmLoading={passwordLoading}
        destroyOnHidden
        forceRender
        width={420}
      >
        <Form form={passwordForm} layout="vertical" autoComplete="off">
          <Form.Item name="old_password" label="原密码" rules={[{ required: true, message: "请输入原密码" }]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item name="new_password" label="新密码" rules={[{ required: true, message: "请输入新密码" }]}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="confirm_password"
            label="确认新密码"
            dependencies={["new_password"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue("new_password") === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(new Error("两次输入的新密码不一致"));
                }
              })
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
