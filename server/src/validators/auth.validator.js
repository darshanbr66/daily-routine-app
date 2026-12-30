const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

const MIN_PASSWORD_LENGTH = 8;
const MAX_NAME_LENGTH = 100;

const checkNewPassword = (password) => {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw badRequest(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
};

/** The email is checked by the service. */
const checkRegistration = ({ firstName, lastName, password }) => {
  if (typeof firstName !== "string" || !firstName.trim()) {
    throw badRequest("Enter your first name.");
  }
  if (lastName !== undefined && lastName !== null && typeof lastName !== "string") {
    throw badRequest("Enter a valid last name.");
  }
  if (firstName.length > MAX_NAME_LENGTH || (lastName ?? "").length > MAX_NAME_LENGTH) {
    throw badRequest(`Names can have up to ${MAX_NAME_LENGTH} characters.`);
  }
  checkNewPassword(password);
};

const checkLogin = ({ password }) => {
  if (typeof password !== "string" || !password) {
    throw badRequest("Enter your email and password.");
  }
};

module.exports = { checkRegistration, checkLogin, checkNewPassword };
