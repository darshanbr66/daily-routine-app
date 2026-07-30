import api from "@/api/axios";

/**
 * Get Current User Profile
 */
export const getProfile = async () => {
  const response = await api.get("/users/profile");
  return response.data;
};

/**
 * Update Current User Profile
 */
export const updateProfile = async (profileData) => {
  const response = await api.patch(
    "/users/profile",
    profileData
  );

  return response.data;
};

export const changePassword = async (
  passwordData
) => {
  const response = await api.patch(
    "/users/change-password",
    passwordData
  );

  return response.data;
};