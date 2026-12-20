const AppError = require("../utils/AppError");

const { ROLES } = require("../constants/roles");

const {
  successResponse,
  errorResponse,
  parseJsonBody,
  getIdempotencyKey,
  handleError,
} = require("../utils/http");

const { getAuthenticatedUser, requireRole } = require("../utils/auth");

const { createInventoryRecord } = require("../services/inventory.service");

const { saveInventory } = require("../repositories/inventory.repository");

const { createRequestRecord } = require("../services/request.service");

const {
  saveRequest,
  getRequestById,
} = require("../repositories/request.repository");

const { reserveClaim } = require("../services/reservation.service");

const { getClaimById } = require("../repositories/claim.repository");

const {
  pickupClaim,
  cancelClaim,
} = require("../services/claimLifecycle.service");

const { confirmDelivery } = require("../services/delivery.service");

const { updateShelterDemand } = require("../services/demandUpdate.service");

const { extractShelterRequest } = require("../services/aiExtraction.service");

const {
  getReallocationOptions,
  confirmReallocation,
} = require("../services/reallocation.service");

const { enrichAllocations } = require("../services/allocationDetails.service");

const { getShelterById } = require("../repositories/reallocation.repository");

const {
  listCollectionPoints,
  getCollectionPointById,
  listInventory,
  listVerifiedShelters,
  listSheltersByRepresentative,
  listRequests,
  listOpenRequests,
  listClaimsByVolunteer,
  listAllocationsByClaim,
} = require("../repositories/catalog.repository");

// API prefix
const API_PREFIX = "/api/v1";

// Verify shelter eligibility and ownership
async function authorizeShelter(user, shelterId) {
  requireRole(user, ROLES.COORDINATOR, ROLES.SHELTER);

  if (typeof shelterId !== "string" || !shelterId.trim()) {
    throw new AppError(
      "Valid shelter ID is required",
      400,
      "INVALID_SHELTER_ID",
    );
  }

  const shelter = await getShelterById(shelterId);

  if (
    !shelter ||
    shelter.isActive !== true ||
    shelter.verificationStatus !== "VERIFIED"
  ) {
    throw new AppError(
      "Active verified shelter not found",
      404,
      "SHELTER_NOT_FOUND",
    );
  }

  if (user.role === ROLES.SHELTER && shelter.representativeId !== user.userId) {
    throw new AppError(
      "You do not own this shelter",
      403,
      "SHELTER_ACCESS_DENIED",
    );
  }

  return shelter;
}

// Verify claim ownership
async function authorizeClaim(user, claimId) {
  requireRole(user, ROLES.VOLUNTEER);

  const claim = await getClaimById(claimId);

  if (!claim) {
    throw new AppError("Claim not found", 404, "CLAIM_NOT_FOUND");
  }

  if (claim.volunteerId !== user.userId) {
    throw new AppError("You do not own this claim", 403, "CLAIM_ACCESS_DENIED");
  }

  return claim;
}

// Do not expose internal idempotency information
function publicClaim(claim) {
  const { idempotencyKey, fingerprint, ...safeClaim } = claim;

  return safeClaim;
}

// Expose only necessary shelter information
function publicShelter(shelter) {
  return {
    shelterId: shelter.shelterId,
    name: shelter.name,
    address: shelter.address,
    latitude: shelter.latitude,
    longitude: shelter.longitude,
    isActive: shelter.isActive,
    verificationStatus: shelter.verificationStatus,
  };
}

// Expose request information without private notes
function publicRequest(request) {
  const { notes, ...safeRequest } = request;

  return safeRequest;
}

// Ensure URL and body identifiers cannot conflict
function withPathId(body, field, value) {
  if (Object.hasOwn(body, field) && body[field] !== value) {
    throw new AppError(
      "Request identifier does not match URL",
      400,
      "IDENTIFIER_MISMATCH",
    );
  }

  return {
    ...body,
    [field]: value,
  };
}

// Main Lambda handler
async function handler(event) {
  const requestId = event.requestContext?.requestId;

  try {
    const method = event.httpMethod;

    const path = (event.path ?? "").replace(/\/+$/, "");

    // Public health endpoint
    if (method === "GET" && path === `${API_PREFIX}/health`) {
      return successResponse({
        service: "WarmBridge AI",
        status: "healthy",
      });
    }

    // All remaining endpoints require authentication
    const user = getAuthenticatedUser(event);

    // Current authenticated user
    if (method === "GET" && path === `${API_PREFIX}/me`) {
      const shelters =
        user.role === ROLES.SHELTER
          ? await listSheltersByRepresentative(user.userId)
          : [];

      return successResponse({
        ...user,
        shelters: shelters.map(publicShelter),
      });
    }

    // List collection points
    if (method === "GET" && path === `${API_PREFIX}/collection-points`) {
      const points = await listCollectionPoints();

      return successResponse(
        points.map((point) => ({
          collectionPointId: point.collectionPointId,
          name: point.name,
          address: point.address,
          latitude: point.latitude,
          longitude: point.longitude,
          isActive: point.isActive,
        })),
      );
    }

    // List inventory
    if (method === "GET" && path === `${API_PREFIX}/inventory`) {
      return successResponse(await listInventory());
    }

    // Create inventory
    if (method === "POST" && path === `${API_PREFIX}/inventory`) {
      requireRole(user, ROLES.COORDINATOR);

      const body = parseJsonBody(event);

      const inventory = createInventoryRecord(body);

      const point = await getCollectionPointById(inventory.collectionPointId);

      if (!point || point.isActive !== true) {
        throw new AppError(
          "Active collection point not found",
          404,
          "COLLECTION_POINT_NOT_FOUND",
        );
      }

      await saveInventory(inventory);

      return successResponse(inventory, 201);
    }

    // List verified shelters
    if (method === "GET" && path === `${API_PREFIX}/shelters`) {
      const shelters = await listVerifiedShelters();

      return successResponse(shelters.map(publicShelter));
    }

    // List shelter requests
    if (method === "GET" && path === `${API_PREFIX}/requests`) {
      if (user.role === ROLES.COORDINATOR) {
        return successResponse(await listRequests());
      }

      if (user.role === ROLES.SHELTER) {
        const [requests, shelters] = await Promise.all([
          listRequests(),
          listSheltersByRepresentative(user.userId),
        ]);

        const ownedShelterIds = new Set(
          shelters.map((shelter) => shelter.shelterId),
        );

        return successResponse(
          requests.filter((request) => ownedShelterIds.has(request.shelterId)),
        );
      }

      requireRole(user, ROLES.VOLUNTEER);

      const [requests, shelters] = await Promise.all([
        listOpenRequests(),
        listVerifiedShelters(),
      ]);

      const eligibleShelterIds = new Set(
        shelters.map((shelter) => shelter.shelterId),
      );

      return successResponse(
        requests
          .filter((request) => eligibleShelterIds.has(request.shelterId))
          .map(publicRequest),
      );
    }

    // Extract shelter request suggestions using AI
    if (method === "POST" && path === `${API_PREFIX}/ai/extract-request`) {
      requireRole(user, ROLES.SHELTER, ROLES.COORDINATOR);

      const body = parseJsonBody(event);

      try {
        const result = await extractShelterRequest(body);

        return successResponse(result);
      } catch (error) {
        // Return safe, actionable AI-specific errors.
        const allowedAiErrors = new Set([
          "AI_NOT_CONFIGURED",
          "AI_RATE_LIMIT",
          "AI_PROVIDER_ERROR",
          "AI_CONNECTION_ERROR",
          "AI_TIMEOUT",
          "AI_INCOMPLETE_RESPONSE",
          "AI_EMPTY_RESPONSE",
          "AI_INVALID_JSON",
          "AI_INVALID_OUTPUT",
        ]);

        if (error instanceof AppError && allowedAiErrors.has(error.code)) {
          console.warn(
            JSON.stringify({
              requestId,
              errorCode: error.code,
              service: "AI_EXTRACTION",
            }),
          );

          return errorResponse(error.statusCode, error.code, error.message);
        }

        throw error;
      }
    }

    // Create shelter request
    if (method === "POST" && path === `${API_PREFIX}/requests`) {
      requireRole(user, ROLES.SHELTER, ROLES.COORDINATOR);

      const body = parseJsonBody(event);

      const request = createRequestRecord(body);

      await authorizeShelter(user, request.shelterId);

      await saveRequest(request);

      return successResponse(request, 201);
    }

    // Update shelter demand
    const requestMatch = path.match(/^\/api\/v1\/requests\/([^/]+)$/);

    if (method === "PATCH" && requestMatch) {
      requireRole(user, ROLES.SHELTER, ROLES.COORDINATOR);

      const targetRequestId = requestMatch[1];

      const body = withPathId(
        parseJsonBody(event),
        "requestId",
        targetRequestId,
      );

      const request = await getRequestById(targetRequestId);

      if (!request) {
        throw new AppError("Request not found", 404, "REQUEST_NOT_FOUND");
      }

      const shelter = await authorizeShelter(user, request.shelterId);

      const result = await updateShelterDemand(body, {
        userId: user.userId,
        role: user.role,
        shelterId: shelter.shelterId,
      });

      return successResponse(result);
    }

    // Reserve resources
    if (method === "POST" && path === `${API_PREFIX}/claims`) {
      requireRole(user, ROLES.VOLUNTEER);

      const body = parseJsonBody(event);

      const idempotencyKey = getIdempotencyKey(event);

      const result = await reserveClaim(body, user.userId, idempotencyKey);

      return successResponse(
        {
          ...result,
          claim: publicClaim(result.claim),
        },
        result.replayed ? 200 : 201,
      );
    }

    // Retrieve volunteer's own claims
    if (method === "GET" && path === `${API_PREFIX}/claims/me`) {
      requireRole(user, ROLES.VOLUNTEER);

      const claims = await listClaimsByVolunteer(user.userId);

      return successResponse(claims.map(publicClaim));
    }

    // Claim-specific operations
    const claimMatch = path.match(
      /^\/api\/v1\/claims\/([^/]+)\/(allocations|pickup|cancel|deliver|reallocation-options|reallocate)$/,
    );

    if (claimMatch) {
      const claimId = claimMatch[1];

      const action = claimMatch[2];

      await authorizeClaim(user, claimId);

      // Retrieve claim allocations with destination details
      if (method === "GET" && action === "allocations") {
        const allocations = await listAllocationsByClaim(claimId);

        const enrichedAllocations = await enrichAllocations(allocations);

        return successResponse(enrichedAllocations);
      }

      // Confirm pickup
      if (method === "POST" && action === "pickup") {
        const result = await pickupClaim(claimId, user.userId);

        return successResponse({
          ...result,
          claim: publicClaim(result.claim),
        });
      }

      // Cancel reservation
      if (method === "POST" && action === "cancel") {
        const result = await cancelClaim(claimId, user.userId);

        return successResponse({
          ...result,
          claim: publicClaim(result.claim),
        });
      }

      // Confirm delivery
      if (method === "POST" && action === "deliver") {
        const body = withPathId(parseJsonBody(event), "claimId", claimId);

        const result = await confirmDelivery(
          body,
          user.userId,
          getIdempotencyKey(event),
        );

        return successResponse(result);
      }

      // Retrieve reallocation recommendations
      if (method === "GET" && action === "reallocation-options") {
        const allocationId = event.queryStringParameters?.allocationId;

        if (typeof allocationId !== "string" || !allocationId.trim()) {
          throw new AppError(
            "Allocation ID is required",
            400,
            "ALLOCATION_ID_REQUIRED",
          );
        }

        const [requests, shelters] = await Promise.all([
          listOpenRequests(),
          listVerifiedShelters(),
        ]);

        const shelterMap = new Map(
          shelters.map((shelter) => [shelter.shelterId, shelter]),
        );

        const candidates = requests
          .filter((request) => shelterMap.has(request.shelterId))
          .map((request) => ({
            request,
            shelter: shelterMap.get(request.shelterId),
          }));

        const result = await getReallocationOptions(
          {
            claimId,
            sourceAllocationId: allocationId,
          },
          user.userId,
          candidates,
        );

        return successResponse(result);
      }

      // Confirm reallocation
      if (method === "POST" && action === "reallocate") {
        const body = withPathId(parseJsonBody(event), "claimId", claimId);

        const result = await confirmReallocation(
          body,
          user.userId,
          getIdempotencyKey(event),
        );

        return successResponse(result);
      }
    }

    // Unknown route
    return errorResponse(404, "ROUTE_NOT_FOUND", "API endpoint not found");
  } catch (error) {
    return handleError(error, requestId);
  }
}

module.exports = {
  handler,
};
