import api from "@/api/axios";

export const getUsers = async () => {
  const { data } = await api.get("/admin/users");

  return data.data;
};

export const getUser = async (userId) => {
  const { data } = await api.get(`/admin/users/${userId}`);

  return data.data;
};

export const getDashboardStats = async () => {
  const { data } = await api.get("/admin/dashboard");

  return data.data;
};

export const getUserTasks = async (userId) => {
  const { data } = await api.get(
    `/admin/users/${userId}/tasks`
  );

  return data.data;
};