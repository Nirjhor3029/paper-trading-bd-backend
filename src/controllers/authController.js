const authService = require('../services/authService');
const AuthDTO = require('../dtos/auth.dto');
const ResponseFormatter = require('../utils/response');

/** Legacy /api/auth/* endpoints for the old React Native app. New clients use /api/v1/auth. */
class AuthController {
  async register(req, res) {
    const { user, token } = await authService.register(req.body);
    ResponseFormatter.created(res, AuthDTO.toRegisterResponse(user, token), 'Registration successful');
  }

  async login(req, res) {
    const { user, token } = await authService.login(req.body);
    ResponseFormatter.success(res, AuthDTO.toLoginResponse(user, token), 'Login successful');
  }

  async getProfile(req, res) {
    const { user, wallet } = await authService.getProfile(req.user._id);
    ResponseFormatter.success(res, AuthDTO.toProfileResponse(user, wallet), 'Profile retrieved successfully');
  }

  async forgotPassword(req, res) {
    // The code is emailed; it is never part of the response.
    const result = await authService.forgotPassword(req.body);
    ResponseFormatter.success(res, null, result.message);
  }

  async resetPassword(req, res) {
    const { user, token } = await authService.resetPassword(req.body);
    ResponseFormatter.success(res, AuthDTO.toLoginResponse(user, token), 'Password reset successful');
  }

  async changePassword(req, res) {
    const { user, token } = await authService.changePasswordLegacy(req.user._id, req.body);
    ResponseFormatter.success(res, AuthDTO.toLoginResponse(user, token), 'Password changed successfully');
  }
}

const c = new AuthController();
module.exports = {
  register: (req, res) => c.register(req, res),
  login: (req, res) => c.login(req, res),
  getProfile: (req, res) => c.getProfile(req, res),
  forgotPassword: (req, res) => c.forgotPassword(req, res),
  resetPassword: (req, res) => c.resetPassword(req, res),
  changePassword: (req, res) => c.changePassword(req, res),
};
