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

export const getUserHabits = async (userId) => {
  const { data } = await api.get(
    `/admin/users/${userId}/habits`
  );

  return data.data;
};

export const getUserGoals = async (userId) => {
  const { data } = await api.get(
    `/admin/users/${userId}/goals`
  );

  return data.data;
};

export const getUserEvents = async (userId, params = {}) => {
  const { data } = await api.get(
    `/admin/users/${userId}/events`,
    {
      params,
    }
  );

  return data.data;
};

export const getUserNotes = async (userId, params = {}) => {
  const { data } = await api.get(
    `/admin/users/${userId}/notes`,
    {
      params,
    }
  );

  return data.data;
};

export const getUserRoutines = async (
  userId,
  params = {}
) => {
  const { data } = await api.get(
    `/admin/users/${userId}/routines`,
    {
      params,
    }
  );

  return data.data;
};