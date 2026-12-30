import {
  createBrowserRouter,
  Navigate,
} from "react-router-dom";

import LoginPage from "@/features/auth/pages/LoginPage";
import DashboardLayout from "@/layouts/DashboardLayout";
import DashboardPage from "@/features/dashboard/pages/DashboardPage";
import ProtectedRoute from "@/routes/ProtectedRoute";
import TasksPage from "@/features/tasks/pages/TasksPage";
import HabitsPage from "@/features/habits/pages/HabitsPage";
import CalendarPage from "@/features/calendar/pages/CalendarPage";
import GoalsPage from "@/features/goals/pages/GoalsPage";
import NotesPage from "@/features/notes/pages/NotesPage";
import SettingsPage from "@/features/settings/pages/SettingsPage";
import RegisterPage from "@/features/auth/pages/RegisterPage";
import ForgotPasswordPage from "@/features/auth/pages/ForgotPasswordPage";
import ResetPasswordPage from "@/features/auth/pages/ResetPasswordPage";
import RoutinesPage from "@/features/routines/pages/RoutinesPage";
import AdminLayout from "@/features/admin/layout/AdminLayout";
import AnnouncementsPage from "@/features/admin/pages/AnnouncementsPage";
import AnnouncementEditorPage from "@/features/admin/pages/AnnouncementEditorPage";
import AnnouncementDetailsPage from "@/features/admin/pages/AnnouncementDetailsPage";
import AuditLogPage from "@/features/admin/pages/AuditLogPage";
import UnsubscribePage from "@/features/announcements/pages/UnsubscribePage";
import AdminDashboardPage from "@/features/admin/pages/AdminDashboardPage";
import UsersPage from "@/features/admin/pages/UsersPage";
import UserDetailsPage from "@/features/admin/pages/UserDetailsPage";
import SharedPage from "@/features/shares/pages/SharedPage";
import SharedNoteDashboardPage from "@/features/shares/pages/SharedNoteDashboardPage";
import PublicSharePage from "@/features/shares/pages/PublicSharePage";
import SplitGroupsPage from "@/features/split-settle/pages/SplitGroupsPage";
import SplitGroupPage from "@/features/split-settle/pages/SplitGroupPage";
import SplitInvitePage from "@/features/split-settle/pages/SplitInvitePage";
import SplitSettingsPage from "@/features/split-settle/pages/SplitSettingsPage";
import SplitLayout from "@/features/split-settle/layout/SplitLayout";
import SplitHomePage from "@/features/split-settle/pages/SplitHomePage";
import SplitPersonPage from "@/features/split-settle/pages/SplitPersonPage";
import SplitPersonalPage from "@/features/split-settle/pages/SplitPersonalPage";
import SplitInsightsPage from "@/features/split-settle/pages/SplitInsightsPage";
import SplitActivityPage from "@/features/split-settle/pages/SplitActivityPage";
import CopyCodePage from "@/features/savings/pages/CopyCodePage";
import SavingsPage from "@/features/savings/pages/SavingsPage";
import { isSplitSettleEnabled } from "@/features/split-settle/lib/flags";

// Split & Settle routes exist only while VITE_SPLIT_SETTLE_ENABLED=true
const splitEnabled = isSplitSettleEnabled();

const router = createBrowserRouter([
  {
    path: "/",
    element: <Navigate to="/login" replace />,
  },
  {
    path: "/login",
    element: <LoginPage />,
  },
  {
    path: "/register",
    element: <RegisterPage />,
  },
  {
    path: "/forgot-password",
    element: <ForgotPasswordPage />,
  },
  {
    path: "/reset-password/:token",
    element: <ResetPasswordPage />,
  },
  {
    path: "/copy-code",
    element: <CopyCodePage />,
  },
  {
    path: "/unsubscribe",
    element: <UnsubscribePage />,
  },
  {
    path: "/s/:token",
    element: <PublicSharePage />,
  },
  ...(splitEnabled
    ? [
        {
          path: "/split/invite/:token",
          element: <SplitInvitePage />,
        },
      ]
    : []),
  {
    path: "/dashboard",
    element: (
      <ProtectedRoute>
        <DashboardLayout />
      </ProtectedRoute>
    ),
    children: [
      {
        index: true,
        element: <DashboardPage />,
      },
      {
          path: "tasks",
          element: <TasksPage />,
      },
      {
          path: "habits",
          element: <HabitsPage />,
      },
      {
          path: "calendar",
          element: <CalendarPage />,
      },
      {
          path: "goals",
          element: <GoalsPage />,
      },
      {
          path: "notes",
          element: <NotesPage />,
      },
      {
          path: "shared",
          element: <SharedPage />,
      },
      {
          path: "shared/:token",
          element: <SharedNoteDashboardPage />,
      },
      {
          path: "settings",
          element: <SettingsPage />,
      },
      {
          path: "routines",
          element: <RoutinesPage />,
      },
      {
          path: "savings",
          element: <SavingsPage />,
      },
      ...(splitEnabled
        ? [
            {
              path: "split",
              element: <SplitLayout />,
              children: [
                { index: true, element: <SplitHomePage /> },
                { path: "groups", element: <SplitGroupsPage /> },
                { path: "groups/:groupId", element: <SplitGroupPage /> },
                { path: "people/:key", element: <SplitPersonPage /> },
                { path: "personal", element: <SplitPersonalPage /> },
                { path: "insights", element: <SplitInsightsPage /> },
                { path: "activity", element: <SplitActivityPage /> },
                { path: "settings", element: <SplitSettingsPage /> },
              ],
            },
          ]
        : []),
      {
        path: "admin",
        element: (
          <ProtectedRoute allowedRoles={["admin"]}>
            <AdminLayout />
          </ProtectedRoute>
        ),
        children: [
          { index: true, element: <AdminDashboardPage /> },
          { path: "users", element: <UsersPage /> },
          { path: "users/:id", element: <UserDetailsPage /> },
          { path: "announcements", element: <AnnouncementsPage /> },
          { path: "announcements/new", element: <AnnouncementEditorPage /> },
          { path: "announcements/:id", element: <AnnouncementDetailsPage /> },
          { path: "announcements/:id/edit", element: <AnnouncementEditorPage /> },
          { path: "audit", element: <AuditLogPage /> },
        ],
      },
    ],
  },
]);

export default router;