const mongoose = require('mongoose');

/** Which bundled lessons a user finished, and their quiz score. */
const lessonProgressSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  lessonId: { type: String, required: true, maxlength: 64 },
  completedAt: { type: Date, default: Date.now },
  completedDay: { type: Date, required: true }, // BD day, for streaks
  quizScore: { type: Number, default: null, min: 0 },
  quizTotal: { type: Number, default: null, min: 0 },
}, {
  timestamps: true,
  collection: 'lesson_progress',
});

lessonProgressSchema.index({ userId: 1, lessonId: 1 }, { unique: true });

module.exports = mongoose.model('LessonProgress', lessonProgressSchema);
