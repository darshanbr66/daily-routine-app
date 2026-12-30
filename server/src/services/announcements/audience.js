const preferenceRepository = require("../../repositories/emailPreference.repository");
const { escapeRegex } = require("../../repositories/adminContent.repository");

const SUGGESTIONS = 10;

const selectedUsers = (audience) => (audience.type === "selected" ? audience.users : null);

/** Everyone in the audience who can receive announcements now, in pages. */
async function* recipients(audience, match) {
  let afterId = null;
  do {
    const page = await preferenceRepository.eligiblePage({
      afterId,
      users: selectedUsers(audience),
      match,
    });
    if (page.recipients.length > 0) yield page.recipients;
    afterId = page.nextId;
  } while (afterId);
}

const count = async (audience) => {
  let total = 0;
  for await (const page of recipients(audience)) total += page.length;
  return total;
};

const view = ({ _id, firstName, lastName, email }) => ({
  id: String(_id),
  name: [firstName, lastName].filter(Boolean).join(" ") || email,
  email,
});

/** Eligible people to choose from. */
const suggest = async (search) => {
  const pattern = new RegExp(escapeRegex(search), "i");
  const match = search
    ? { $or: [{ firstName: pattern }, { lastName: pattern }, { email: pattern }] }
    : {};
  const found = [];
  for await (const page of recipients({ type: "all" }, match)) {
    found.push(...page.map(view));
    if (found.length >= SUGGESTIONS) break;
  }
  return found.slice(0, SUGGESTIONS);
};

module.exports = { recipients, count, suggest };
