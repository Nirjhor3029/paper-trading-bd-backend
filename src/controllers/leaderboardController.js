const leaderboardService = require('../services/leaderboardService');
const ResponseFormatter = require('../utils/response');

/** Legacy /api/leaderboard endpoints, now backed by the precomputed v1 leaderboard. */
class LeaderboardController {
  async getLeaderboard(req, res) {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const skip = parseInt(req.query.skip, 10) || 0;
    const { items, total } = await leaderboardService.getLeaderboard('all', { limit, offset: skip });
    ResponseFormatter.paginated(res, items, Math.floor(skip / limit) + 1, limit, total, 'Leaderboard retrieved successfully');
  }

  async getUserRank(req, res) {
    const rank = await leaderboardService.getMyRank(req.user._id, 'all');
    if (!rank) return ResponseFormatter.success(res, { rank: null, totalValue: 0 }, 'No rank data yet');
    return ResponseFormatter.success(res, rank, 'User rank retrieved successfully');
  }
}

module.exports = new LeaderboardController();
