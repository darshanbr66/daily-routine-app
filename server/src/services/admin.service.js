const adminRepository = require("../repositories/admin.repository");

class AdminService {
  async getUsers() {
    return await adminRepository.getUsers();
  }

  async getUserById(userId) {
    const user =
      await adminRepository.getUserById(userId);

    if (!user) {
      throw new Error("User not found");
    }

    return user;
  }

  async getDashboardStats() {
    const [
        totalUsers,
        activeUsers,
        blockedUsers,
        admins,
    ] = await Promise.all([
        adminRepository.getTotalUsers(),
        adminRepository.getActiveUsers(),
        adminRepository.getBlockedUsers(),
        adminRepository.getAdminUsers(),
    ]);

    return {
        totalUsers,
        activeUsers,
        blockedUsers,
        admins,
    };
  }

}

module.exports = new AdminService();