import { MenuFoldOutlined, MenuUnfoldOutlined } from "@ant-design/icons";
import { Button, Layout, Menu, Tooltip } from "antd";
import { useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { primaryNavItems } from "../../app/navigation";
import { TopStatusBar } from "./TopStatusBar";

const { Sider, Content } = Layout;

function activeKeyFromPath(pathname: string) {
  if (pathname === "/") return "dashboard";
  return primaryNavItems.find((item) => pathname.startsWith(item.path) && item.path !== "/")?.key || "dashboard";
}

export function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(() => window.localStorage.getItem("liuli.sider.collapsed") === "true");
  const activeKey = activeKeyFromPath(location.pathname);

  const mainMenuItems = useMemo(
    () =>
      primaryNavItems
        .filter((item) => item.key !== "console")
        .map((item) => ({ key: item.key, icon: item.icon, label: item.label })),
    []
  );
  const bottomMenuItems = useMemo(
    () =>
      primaryNavItems
        .filter((item) => item.key === "console")
        .map((item) => ({ key: item.key, icon: item.icon, label: item.label })),
    []
  );

  function handleMenuClick(key: string) {
    const item = primaryNavItems.find((nav) => nav.key === key);
    if (item) navigate(item.path);
  }

  function toggleCollapsed() {
    const next = !collapsed;
    window.localStorage.setItem("liuli.sider.collapsed", String(next));
    setCollapsed(next);
  }

  const collapseButton = (
    <Button
      type="text"
      className="sider-collapse-btn"
      icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
      aria-label={collapsed ? "展开菜单" : "收起菜单"}
      onClick={toggleCollapsed}
    >
      {!collapsed ? "收起菜单" : null}
    </Button>
  );

  return (
    <Layout className="app-shell">
      <Sider width={180} collapsedWidth={56} collapsed={collapsed} className="app-sider" theme="light">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <img src="/favicon.svg" alt="logo" />
          </div>
          {!collapsed ? <span className="brand-title">投研工作台</span> : null}
        </div>
        <Menu
          mode="inline"
          className="sider-main-menu"
          selectedKeys={[activeKey]}
          items={mainMenuItems}
          onClick={(event) => handleMenuClick(event.key)}
        />
        <div className="sider-bottom">
          <Menu
            mode="inline"
            selectedKeys={[activeKey]}
            items={bottomMenuItems}
            onClick={(event) => handleMenuClick(event.key)}
          />
          {collapsed ? (
            <Tooltip title="展开菜单" placement="right">
              {collapseButton}
            </Tooltip>
          ) : (
            collapseButton
          )}
        </div>
      </Sider>
      <Layout>
        <TopStatusBar />
        <Content className="app-content">
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
