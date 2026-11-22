import api from "@/api/axios";

/**
 * Get Notes
 */
export const getNotes = async ({
  search = "",
  category = "",
  isPinned = "",
} = {}) => {
  const response = await api.get("/notes", {
    params: {
      search,
      category,
      isPinned,
    },
  });

  return response.data;
};

/**
 * Get Single Note
 */
export const getNoteById = async (id) => {
  const response = await api.get(`/notes/${id}`);

  return response.data;
};

/**
 * Create Note
 */
export const createNote = async (note) => {
  const response = await api.post(
    "/notes",
    note
  );

  return response.data;
};

/**
 * Update Note
 */
export const updateNote = async ({
  id,
  data,
}) => {
  const response = await api.put(
    `/notes/${id}`,
    data
  );

  return response.data;
};

/**
 * Delete Note
 */
export const deleteNote = async (id) => {
  const response = await api.delete(
    `/notes/${id}`
  );

  return response.data;
};

/**
 * Upload Attachment (one file)
 */
export const uploadNoteAttachment = async ({
  noteId,
  file,
}) => {
  const formData = new FormData();
  formData.append("file", file);

  const response = await api.post(
    `/notes/${noteId}/attachments`,
    formData,
    {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    }
  );

  return response.data;
};

/**
 * Fetch Attachment as Blob (auth header required)
 */
export const fetchNoteAttachment = async ({
  noteId,
  fileId,
}) => {
  const response = await api.get(
    `/notes/${noteId}/attachments/${fileId}`,
    { responseType: "blob" }
  );

  return response.data;
};

/**
 * Delete Attachment
 */
export const deleteNoteAttachment = async ({
  noteId,
  fileId,
}) => {
  const response = await api.delete(
    `/notes/${noteId}/attachments/${fileId}`
  );

  return response.data;
};
