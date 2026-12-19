const AppError = require("./AppError");

const { ROLES } = require("../constants/roles");


// Extract Cognito groups from authorizer claims
function parseGroups(rawGroups) {
  if (Array.isArray(rawGroups)) {
    return rawGroups.filter(
      (group) => typeof group === "string"
    );
  }

  if (typeof rawGroups !== "string") {
    return [];
  }

  return rawGroups
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((group) =>
      group.trim().replace(/^"|"$/g, "")
    )
    .filter(Boolean);
}


// Retrieve authenticated user from API Gateway
function getAuthenticatedUser(event) {
  const claims =
    event.requestContext?.authorizer?.claims;


  // Never accept identity from request body
  if (
    !claims ||
    typeof claims.sub !== "string" ||
    !claims.sub.trim()
  ) {
    throw new AppError(
      "Authentication is required",
      401,
      "UNAUTHENTICATED"
    );
  }


  // Require Cognito access token
  if (claims.token_use !== "access") {
    throw new AppError(
      "A valid access token is required",
      401,
      "INVALID_TOKEN_TYPE"
    );
  }


  // Extract assigned Cognito groups
  const groups = parseGroups(
    claims["cognito:groups"]
  );


  const validRoles = [
    ...new Set(
      groups.filter((group) =>
        Object.values(ROLES).includes(group)
      )
    ),
  ];


  // Each MVP user must have exactly one role
  if (validRoles.length !== 1) {
    throw new AppError(
      "A valid application role is required",
      403,
      "INVALID_USER_ROLE"
    );
  }


  return {
    userId: claims.sub,
    role: validRoles[0],
  };
}


// Verify that user has an allowed role
function requireRole(user, ...allowedRoles) {
  if (!user || !user.userId) {
    throw new AppError(
      "Authentication is required",
      401,
      "UNAUTHENTICATED"
    );
  }

  if (!allowedRoles.includes(user.role)) {
    throw new AppError(
      "You do not have permission for this operation",
      403,
      "ACCESS_DENIED"
    );
  }

  return user;
}


module.exports = {
  parseGroups,
  getAuthenticatedUser,
  requireRole,
};