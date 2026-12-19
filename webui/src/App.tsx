import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api } from "./lib/api.ts";
import { connectGlobal, type GlobalWsEvent } from "./lib/ws.ts";
import type { SessionSummary, SettingsResponse } from "./lib/types.ts";
import { Sidebar } from "./components/Sidebar.tsx";
import { Home } from "./pages/Home.tsx";
import { Chat } from "./pages/Chat.tsx";
import { SettingsPage } from "./pages/Settings.tsx";
import { ArchivePage } from "./pages/Archive.tsx";
import { SkillsPage } from "./pages/Skills.tsx";
import { SubAgentsPage } from "./pages/SubAgents.tsx";
import { CustomAgentsPage } from "./pages/CustomAgents.tsx";
import { ArtifactsPage } from "./pages/Artifacts.tsx";
import { SlidesPage } from "./pages/Slides.tsx";
import { DesignsPage } from "./pages/Designs.tsx";
import { ConnectorsPage } from "./pages/Connectors.tsx";
import { ChannelsPage } from "./pages/Channels.tsx";
import { McpPage } from "./pages/Mcp.tsx";
import { MemoryPage } from "./pages/Memory.tsx";
import { KnowledgePage } from "./pages/Knowledge.tsx";
import { MultiAgentPage } from "./pages/MultiAgent.tsx";
import { SideBySide } from "./pages/SideBySide.tsx";
import { PageSkeleton } from "./components/PageSkeleton.tsx";

const AutomationsPage = lazy(() =>
  import("./pages/Automations.tsx").then((module) => ({ default: module.AutomationsPage })),
);

function ChatRoute(props: Omit<React.ComponentProps<typeof Chat>, "id">) {
  const location = useLocation();
  const raw = location.pathname.replace(/^\/chat\/?/, "");
  const id = raw.startsWith("session=") ? raw.slice("session=".length).split("/")[0] : "";
  if (!id) return <Navigate to="/" replace />;
  return <Chat key={id} id={id} {...props} />;
}

function Shell() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const navigate = useNavigate();

  const refreshSessions = useCallback(() => {
    api
      .sessions()
      .then((res) => setSessions(res.sessions))
      .catch(() => {});
  }, []);

  const refreshSettings = useCallback(() => {
    api
      .settings()
      .then(setSettings)
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshSessions();
    refreshSettings();
  }, [refreshSessions, refreshSettings]);

  useEffect(() => {
    const disconnect = connectGlobal((event: GlobalWsEvent) => {
      if (event.type === "sessions" && event.sessions) {
        setSessions(event.sessions as SessionSummary[]);
        return;
      }
      if (event.type === "session_status" && event.sessionId) {
        setSessions((prev) => prev.map((s) => (s.id === event.sessionId ? { ...s, status: (event.status as SessionSummary["status"]) ?? s.status } : s)));
        return;
      }
      if (event.type === "title" && event.sessionId && event.title) {
        setSessions((prev) => prev.map((s) => (s.id === event.sessionId ? { ...s, title: event.title! } : s)));
        return;
      }
      if (event.type === "session_created" || event.type === "session_deleted") refreshSessions();
    });
    return disconnect;
  }, [refreshSessions]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        navigate("/");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return (
    <div className="app">
      <Sidebar
        sessions={sessions}
        settings={settings}
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        onNewChat={() => navigate("/")}
        onOpenSettings={() => navigate("/settings")}
        refreshSessions={refreshSessions}
        refreshSettings={refreshSettings}
      />

      <Routes>
        <Route
          path="/"
          element={
            <Home
              settings={settings}
              sidebarOpen={sidebarOpen}
              onOpenSettings={() => navigate("/settings")}
              refreshSessions={refreshSessions}
              refreshSettings={refreshSettings}
            />
          }
        />
        <Route
          path="/settings"
          element={
            <SettingsPage
              onChanged={() => {
                refreshSettings();
                refreshSessions();
              }}
            />
          }
        />
        <Route
          path="/chat/*"
          element={<ChatRoute settings={settings} onOpenSettings={() => navigate("/settings")} refreshSessions={refreshSessions} refreshSettings={refreshSettings} />}
        />
        <Route path="/archive" element={<ArchivePage sessions={sessions} refreshSessions={refreshSessions} />} />
        <Route path="/skills" element={<SkillsPage />} />
        <Route path="/sub-agents" element={<SubAgentsPage />} />
        <Route path="/custom-agents" element={<CustomAgentsPage />} />
        <Route path="/multi-agent" element={<MultiAgentPage />} />
        <Route
          path="/automations"
          element={
            <Suspense fallback={<PageSkeleton />}>
              <AutomationsPage />
            </Suspense>
          }
        />
        <Route path="/artifacts" element={<ArtifactsPage />} />
        <Route path="/slides" element={<SlidesPage />} />
        <Route path="/designs" element={<DesignsPage />} />
        <Route path="/channels" element={<ChannelsPage />} />
        <Route path="/connectors" element={<ConnectorsPage />} />
        <Route path="/mcp" element={<McpPage />} />
        <Route path="/memory" element={<MemoryPage />} />
        <Route path="/knowledge" element={<KnowledgePage />} />
        <Route
          path="/side-by-side"
          element={
            <SideBySide
              sessions={sessions}
              settings={settings}
              onOpenSettings={() => navigate("/settings")}
              refreshSessions={refreshSessions}
              refreshSettings={refreshSettings}
            />
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}
