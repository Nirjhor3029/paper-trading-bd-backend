const LessonProgress = require('../models/LessonProgress');
const marketHours = require('../utils/marketHours');

const DAY = 86400000;

class LearnService {
  async progress(userId, now = new Date()) {
    const rows = await LessonProgress.find({ userId }).sort({ completedAt: 1 }).lean();
    const days = new Set(rows.map((r) => new Date(r.completedDay).getTime()));

    // Streak counts back from today, or from yesterday if nothing is done yet today.
    let cursor = marketHours.bdDayStart(now).getTime();
    if (!days.has(cursor)) cursor -= DAY;
    let streak = 0;
    while (days.has(cursor)) {
      streak += 1;
      cursor -= DAY;
    }

    const weekStart = marketHours.periodStart('week', now).getTime();
    const thisWeek = [];
    for (let i = 0; i < 7; i += 1) thisWeek.push(days.has(weekStart + i * DAY));

    return {
      completed: rows.map((r) => ({
        lessonId: r.lessonId,
        completedAt: r.completedAt,
        quizScore: r.quizScore,
        quizTotal: r.quizTotal,
      })),
      completedCount: rows.length,
      streakDays: streak,
      thisWeek, // Sunday..Saturday
    };
  }

  async complete(userId, lessonId, { quizScore = null, quizTotal = null } = {}, now = new Date()) {
    await LessonProgress.findOneAndUpdate(
      { userId, lessonId },
      {
        $set: { quizScore, quizTotal },
        // Retaking a lesson updates the score but keeps the day it was first finished.
        $setOnInsert: { completedAt: now, completedDay: marketHours.bdDayStart(now) },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
    return this.progress(userId, now);
  }
}

module.exports = new LearnService();
