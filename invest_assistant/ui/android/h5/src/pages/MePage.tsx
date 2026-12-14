import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, LogOut, Moon, Sun, UserRound } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { mobileApi } from "../api/mobileApi";
import { tokenStorageKey } from "../api/client";
import { MobilePageFrame } from "../components/MobilePageFrame";
import { SecondaryNavigation } from "../components/SecondaryNavigation";
import { ErrorState, LoadingState, SectionCard, useSheetDismiss } from "../components/Ui";
import { nativeBridge, type ThemeMode } from "../native/bridge";

const tabs = [{ key: "settings", label: "设置" }] as const;

export function MePage() {
  const navigate = useNavigate();
  const me = useQuery({ queryKey: ["me"], queryFn: mobileApi.me });
  const [theme, setTheme] = useState<ThemeMode>(() => (window.localStorage.getItem("liuli.mobile.theme") as ThemeMode) || "system");
  const currentServer = window.location.origin;
  const [server, setServer] = useState(currentServer);
  const [editingServer, setEditingServer] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  function changeTheme(next: ThemeMode) {
    setTheme(next);
    window.localStorage.setItem("liuli.mobile.theme", next);
    document.documentElement.dataset.theme = next === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : next;
    nativeBridge.setTheme(next);
  }
  function logout() {
    window.localStorage.removeItem(tokenStorageKey);
    nativeBridge.logout();
    navigate("/login", { replace: true });
  }
  const normalizedServer = server.trim();
  const canSaveServer = Boolean(normalizedServer) && normalizedServer !== currentServer;
  function startEditingServer() {
    setServer(currentServer);
    setEditingServer(true);
  }
  function saveServer() {
    if (!canSaveServer) return;
    nativeBridge.setServer(normalizedServer);
  }
  useSheetDismiss(editingServer, () => setEditingServer(false));
  return (
    <MobilePageFrame navigation={<SecondaryNavigation items={tabs} activeKey="settings" onChange={() => undefined} />}>
      {me.isLoading ? <LoadingState /> : me.isError ? <ErrorState onRetry={() => void me.refetch()} /> : (
        <div className="page-stack settings-list">
          <SectionCard>
            <div className="profile-row">
              <div className="profile-avatar"><UserRound /></div>
              <div><strong>{me.data?.username}</strong><span>个人投资账户</span></div>
            </div>
          </SectionCard>
          <SectionCard title="外观">
            <div className="segmented">
              {(["light", "dark", "system"] as ThemeMode[]).map((mode) => (
                <button type="button" className={theme === mode ? "is-active" : ""} key={mode} onClick={() => changeTheme(mode)}>
                  {mode === "light" ? <Sun size={16} /> : mode === "dark" ? <Moon size={16} /> : null}
                  {mode === "light" ? "浅色" : mode === "dark" ? "深色" : "跟随系统"}
                </button>
              ))}
            </div>
          </SectionCard>
          <SectionCard title="应用">
            <button type="button" className="settings-row" onClick={() => navigate("/reports", { state: { fromSection: "me" } })}><span>报告中心</span><ChevronRight /></button>
            <button type="button" className="settings-row" onClick={() => setPasswordOpen(true)}><span>修改密码</span><ChevronRight /></button>
            <button type="button" className="settings-row" aria-label="编辑服务地址" onClick={startEditingServer}>
              <span>服务地址</span>
              <ChevronRight />
            </button>
          </SectionCard>
          <button type="button" className="logout-button" onClick={logout}><LogOut size={18} />退出登录</button>
          <p className="version-text">琉璃 Android H5 · 0.1.0</p>
        </div>
      )}
      {editingServer ? (
        <div className="sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setEditingServer(false); }}>
          <section className="composer-sheet">
            <header><strong>服务地址</strong><button type="button" onClick={() => setEditingServer(false)}>关闭</button></header>
            <input aria-label="服务地址" value={server} onChange={(event) => setServer(event.target.value)} autoFocus />
            <button type="button" className="primary-button" disabled={!canSaveServer} onClick={saveServer}>保存</button>
          </section>
        </div>
      ) : null}
      {passwordOpen ? <PasswordSheet onClose={() => setPasswordOpen(false)} /> : null}
    </MobilePageFrame>
  );
}

function PasswordSheet({ onClose }: { onClose: () => void }) {
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const mutation = useMutation({ mutationFn: () => mobileApi.changePassword(oldPassword, newPassword), onSuccess: onClose });
  const close = () => { if (!mutation.isPending) onClose(); };
  useSheetDismiss(true, close);
  return <div className="sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) close(); }}><section className="composer-sheet"><header><strong>修改密码</strong><button type="button" onClick={close}>关闭</button></header><input type="password" value={oldPassword} onChange={(event) => setOldPassword(event.target.value)} placeholder="原密码" /><input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="新密码" /><button type="button" className="primary-button" disabled={!oldPassword || !newPassword || mutation.isPending} onClick={() => mutation.mutate()}>确认修改</button></section></div>;
}
