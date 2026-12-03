const Note = require("../models/Note");
const { toPlainText } = require("../utils/richText");

/**
 * Create Note
 */
const createNote = async (noteData) => {
  return await Note.create(noteData);
};

/**
 * Get All Notes
 */
const getNotes = async (
  userId,
  filters = {}
) => {
  const query = {
    user: userId,
  };

  if (filters.category) {
    query.category = filters.category;
  }

  if (filters.isPinned !== undefined && filters.isPinned !== "") {
    query.isPinned = filters.isPinned === "true";
  }

  const notes = await Note.find(query).sort({
    isPinned: -1,
    updatedAt: -1,
  });

  const term =
    typeof filters.search === "string"
      ? filters.search.trim().toLowerCase()
      : "";

  if (!term) return notes;

  // Match what the user can read: the title and the note's text, not the
  // HTML tags/attributes of formatted notes. Plain-text (older) notes are
  // matched as-is. Stored content is never changed.
  return notes.filter(
    (note) =>
      (note.title || "").toLowerCase().includes(term) ||
      toPlainText(note.content || "").toLowerCase().includes(term)
  );
};

/**
 * Get Note By ID
 */
const getNoteById = async (
  noteId,
  userId
) => {
  return await Note.findOne({
    _id: noteId,
    user: userId,
  });
};

/**
 * Update Note
 */
const updateNote = async (
  noteId,
  userId,
  updateData
) => {
  return await Note.findOneAndUpdate(
    {
      _id: noteId,
      user: userId,
    },
    updateData,
    {
      new: true,
      runValidators: true,
    }
  );
};

/**
 * Delete Note
 */
const deleteNote = async (
  noteId,
  userId
) => {
  return await Note.findOneAndDelete({
    _id: noteId,
    user: userId,
  });
};

module.exports = {
  createNote,
  getNotes,
  getNoteById,
  updateNote,
  deleteNote,
};