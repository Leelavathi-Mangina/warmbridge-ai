# WarmBridge AI

**AI-Assisted Winter Donation and Resource Allocation Platform**

AWS Winter Hacks 2026 | Problem Statement: Blanket Run

[Live Application](https://warmbridge-ai.amplify.app/) | [Source Code](https://github.com/Leelavathi-Mangina/warmbridge-ai)

## 1. Problem Statement

Winter donation drives involve collection centers, shelters and volunteers working together to distribute blankets and jackets.

When coordination relies on manually maintained records and messages, several challenges can arise:

- Multiple volunteers may attempt to claim the same resources.
- Inventory records may become inconsistent.
- Shelter requirements may change after resources have been collected.
- Volunteers may need to redirect excess resources to other shelters.
- Unstructured and multilingual shelter requests may require manual interpretation.

WarmBridge AI addresses these challenges through transaction-safe inventory management, demand-aware reallocation and human-reviewed AI assistance.

## 2. Solution Overview

WarmBridge AI is a cloud-hosted platform connecting donation coordinators, shelter representatives and volunteers.

The platform manages the resource lifecycle from donation registration to final delivery while maintaining inventory consistency.

Its core design separates AI-assisted interpretation from deterministic business operations. AI helps understand requirements, while validated backend transactions control resource allocation.

## 3. Key Features

### Coordinator Dashboard

- Register donated blankets and jackets.
- Manage inventory across collection points.
- Monitor available, reserved, in-transit and delivered quantities.
- Identify inventory consistency through stock balance indicators.
- Monitor shelter requirements and fulfillment status.

### Shelter Dashboard

- Create resource requests with item type, size, quantity and urgency.
- Update requirements when shelter needs change.
- Monitor committed, delivered and remaining quantities.
- Identify excess commitments caused by reduced demand.
- Extract structured requirements from English, Telugu and mixed-language descriptions using AI.

### Volunteer Dashboard

- View available resources and compatible shelter requests.
- Reserve resources through atomic transactions.
- Confirm resource pickups.
- Cancel eligible reservations.
- View reallocation recommendations when shelter requirements decrease.
- Confirm partial or complete deliveries.
- Track delivery allocations and claim history.

## 4. System Architecture

```mermaid
flowchart TD
    U["Coordinator / Shelter / Volunteer"]
    F["React + Vite Frontend<br/>AWS Amplify Hosting"]
    C["Amazon Cognito<br/>Authentication"]
    A["Amazon API Gateway<br/>REST API"]
    L["AWS Lambda<br/>Node.js Business Logic"]
    D[("Amazon DynamoDB<br/>7 Tables")]
    G["Google Gemini API<br/>Multilingual Extraction"]
    W["Amazon CloudWatch<br/>Operational Logs"]

    U --> F
    F <-->|Authentication| C
    F -->|HTTPS + Access Token| A
    A -->|Token Validation| C
    A --> L
    L <-->|Transactional Operations| D
    L <-->|AI Request Extraction| G
    L --> W
```

The frontend is hosted using AWS Amplify. Amazon Cognito provides authentication, while API Gateway exposes the REST API.

AWS Lambda implements role-based authorization, business validation, inventory transactions and AI integration. Amazon DynamoDB stores application records and supports atomic transactional operations.

The Gemini API is accessed exclusively through the backend. Its API key is not exposed to the frontend.

## 5. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React, Vite, Tailwind CSS |
| Hosting | AWS Amplify |
| Backend | AWS Lambda, Node.js |
| API | Amazon API Gateway REST API |
| Database | Amazon DynamoDB |
| Authentication | Amazon Cognito |
| Authorization | Cognito groups and backend role checks |
| AI | Gemini 3.1 Flash-Lite |
| Schema validation | Zod |
| Testing | Node.js built-in test runner |
| Logging | Amazon CloudWatch |
| Version control | Git and GitHub |

AWS application resources are deployed in the Mumbai region (ap-south-1).

## 6. Database Design

The application uses seven DynamoDB tables.

| Table | Primary Key | Purpose |
|---|---|---|
| WarmBridge-CollectionPoints | collectionPointId | Donation collection locations |
| WarmBridge-Shelters | shelterId | Verified shelter information |
| WarmBridge-InventoryBundles | bundleId | Inventory quantities and stock states |
| WarmBridge-ShelterRequests | requestId | Resource requirements and fulfillment |
| WarmBridge-Claims | claimId | Volunteer reservations and pickups |
| WarmBridge-ClaimAllocations | allocationId | Delivery destination allocations |
| WarmBridge-AuditEvents | eventId | Transactional business event records |

Separating claims from delivery allocations allows a single physical pickup to serve multiple shelters when requirements change.

## 7. Inventory Consistency

The application maintains the following inventory invariant:

```text
Total Quantity =
    Available Quantity
  + Reserved Quantity
  + In-Transit Quantity
  + Delivered Quantity
```

Inventory quantities must remain non-negative.

```mermaid
flowchart LR
    A[Available] -->|Reserve| R[Reserved]
    R -->|Pickup| T[In Transit]
    T -->|Delivery| D[Delivered]
    R -->|Cancel or eligible expiry| A
```

Reallocation changes the destination of committed resources without creating additional physical inventory.

## 8. Concurrency-Safe Reservations

A major challenge in donation coordination is preventing multiple volunteers from reserving the same stock simultaneously.

WarmBridge AI uses DynamoDB transactional writes, conditional expressions and version checks to address this problem.

A successful reservation atomically:

1. Decreases available inventory and increases reserved inventory.
2. Updates the shelter's remaining demand and committed quantity.
3. Creates the volunteer claim.
4. Creates the delivery allocation.
5. Records an audit event.

If any required condition fails, the transaction is rejected without partially applying its changes.

### Idempotency

Reservation, delivery and reallocation operations support idempotency keys.

Repeating an operation with the same key and matching payload returns the existing result instead of creating a duplicate transaction.

Reusing a key with a different payload is rejected.

### Concurrent Reservation Test

A live AWS integration test executed 100 concurrent reservation attempts against a single inventory bundle containing 100 available items.

Each attempt requested all 100 items.

| Metric | Observed Result |
|---|---:|
| Concurrent attempts | 100 |
| Successful reservations | 1 |
| Expected insufficient-stock rejections | 99 |
| Unexpected errors | 0 |
| Final available stock | 0 |
| Final reserved stock | 100 |
| Duplicate successful claims | 0 |

The test used concurrent asynchronous operations within an AWS Lambda invocation. It demonstrates transaction correctness under the tested contention scenario, rather than a general production scalability benchmark.

## 9. Mid-Route Resource Reallocation

Shelter requirements may change after a volunteer collects resources.

For example:

- A volunteer collects 30 blankets for Hope Shelter.
- Hope Shelter reduces its requirement from 30 to 10.
- The remaining 20 blankets become excess committed resources.
- Sunrise Shelter requires 15 blankets.
- Care Shelter requires additional blankets.

WarmBridge AI recommends compatible destinations using:

1. Shelter urgency.
2. Estimated geographic distance.
3. Request creation time.
4. Stable request identifier for deterministic ordering.

Distances are estimated using the Haversine formula. They represent straight-line geographic distances, not road distances or live navigation.

The recommendation algorithm uses greedy allocation and does not claim globally optimal routing.

Recommendations are not reservations. Each confirmed reallocation is validated against current demand, allocation quantities and record versions before an atomic transaction is committed.

### Demonstrated Reallocation Scenario

| Destination | Final Allocation | Delivered |
|---|---:|---:|
| Hope Shelter | 10 | 10 |
| Sunrise Shelter | 15 | 15 |
| Care Shelter | 5 | 5 |
| Total | 30 | 30 |

The original inventory contained 100 blankets.

Final inventory:

```text
Available:  70
Reserved:    0
In transit:  0
Delivered:  30
Total:     100
```

The stock invariant remained balanced throughout the tested lifecycle.

## 10. Multilingual AI Request Assistant

Shelter representatives can describe their requirements using natural language.

The backend sends the description to Gemini 3.1 Flash-Lite and validates the returned structured data.

### Example

Input:

> మాకు పిల్లల కోసం 12 జాకెట్లు మరియు 20 దుప్పట్లు కావాలి.

Extracted requirements:

| Item | Quantity | Size |
|---|---:|---|
| JACKET | 12 | CHILD |
| BLANKET | 20 | GENERAL |

The user reviews the suggestions and explicitly selects an item to populate the request form.

### Ambiguity Handling

Input:

> We need around 30 jackets, mostly for children.

Expected handling:

- Item type: JACKET
- Quantity: Unknown
- Size: UNKNOWN
- Clarification required

The system requests exact quantities and size distribution instead of assuming uncertain values.

### AI Safety and Reliability

- Structured JSON output.
- Zod schema validation.
- Deterministic checks for approximate quantities and ambiguous sizes.
- Explicit human review.
- Manual request form fallback.
- Backend-only API credentials.
- Provider error and timeout handling.

AI does not automatically create shelter requests, assign urgency, reserve resources or modify inventory.

## 11. REST API

Base path: `/api/v1`

| Method | Endpoint | Purpose |
|---|---|---|
| GET | /health | Public service health |
| GET | /me | Authenticated user information |
| GET | /collection-points | Collection point listing |
| GET | /inventory | Inventory listing |
| POST | /inventory | Register donated inventory |
| GET | /shelters | Verified shelter listing |
| GET | /requests | Role-filtered shelter requests |
| POST | /requests | Create shelter request |
| PATCH | /requests/:id | Update shelter demand |
| POST | /claims | Reserve resources |
| GET | /claims/me | Volunteer claim history |
| GET | /claims/:id/allocations | Delivery allocations |
| POST | /claims/:id/pickup | Confirm pickup |
| POST | /claims/:id/cancel | Cancel eligible reservation |
| POST | /claims/:id/deliver | Confirm delivery |
| GET | /claims/:id/reallocation-options | Generate reallocation recommendations |
| POST | /claims/:id/reallocate | Confirm reallocation |
| POST | /ai/extract-request | Extract structured requirements |

All application endpoints except the health endpoint require authentication.

## 12. Security

- Amazon Cognito authentication using the authorization code flow.
- Role-based access for coordinators, shelter representatives and volunteers.
- Backend ownership checks for shelter requests and volunteer claims.
- API Gateway token validation.
- Restricted production CORS origin.
- Server-side schema and business rule validation.
- Resource-scoped DynamoDB permissions.
- Backend-only AI credentials.
- Idempotency and conditional writes for critical operations.
- Audit records for transactional business events.

## 13. Testing and Evaluation

| Test Category | Observed Result |
|---|---|
| Automated backend tests | 293/293 passed |
| AWS integration assertions | 79/79 passed across five scenarios |
| Concurrent reservation attempts | 1 success, 99 expected rejections |
| Transaction rollback | Passed |
| Duplicate reservation prevention | Passed |
| Reservation-to-delivery lifecycle | Passed |
| Live Lambda AI smoke cases | 8/8 expected results matched |
| Production API checks | 3/3 passed |
| Hosted role dashboards | 3/3 verified |
| Hosted Telugu multi-item extraction | Expected fields matched |
| Hosted ambiguous request handling | Clarification generated |

### AI Smoke Test Measurements

Eight live Lambda smoke cases covered English, Telugu, mixed-language input, multiple items, approximate quantities, missing quantities, ambiguous sizes and unsupported items.

| Metric | Observed Result |
|---|---:|
| Expected output matches | 8/8 |
| Schema-valid responses | 8/8 |
| Human review required | 8/8 |
| Average provider latency | 885.13 ms |
| Minimum provider latency | 565 ms |
| Maximum provider latency | 1,140 ms |
| Total reported tokens | 5,321 |

These measurements describe a limited set of smoke tests and do not establish general AI accuracy.

### Test Evidence

- [Lifecycle integration results](docs/test-results/lifecycle-result.json)
- [AI extraction smoke test results](docs/test-results/ai-extraction-result.json)

## 14. Project Structure

```text
warmbridge-ai/
├── backend/
│   ├── config/
│   ├── constants/
│   ├── handlers/
│   ├── integration/
│   ├── repositories/
│   ├── schemas/
│   ├── services/
│   └── utils/
├── frontend/
│   └── src/
├── docs/
│   └── test-results/
├── infrastructure/
├── tests/
├── amplify.yml
└── README.md
```

## 15. Local Development

Prerequisites:

- Node.js 22.18 or later
- npm
- Git
- Configured AWS application resources for live backend operations

Clone the repository:

```bash
git clone https://github.com/Leelavathi-Mangina/warmbridge-ai.git
cd warmbridge-ai
```

Install backend dependencies:

```bash
cd backend
npm ci
cd ..
```

Run automated tests from the repository root:

```bash
node --test tests/*.test.js
```

Install frontend dependencies:

```bash
cd frontend
npm ci
```

Create a local `.env` file using `.env.example` as a reference.

Required frontend configuration:

```dotenv
VITE_API_BASE_URL=<api-base-url>
VITE_COGNITO_AUTHORITY=<cognito-issuer-url>
VITE_COGNITO_CLIENT_ID=<app-client-id>
VITE_COGNITO_DOMAIN=<cognito-domain-url>
VITE_COGNITO_REDIRECT_URI=http://localhost:5173/
```

Start the frontend:

```bash
npm run dev
```

Local authentication and API access require compatible Cognito callback URLs and backend CORS configuration.

The deployed production backend currently restricts browser access to the hosted frontend origin.

## 16. Deployment

The application uses:

- AWS Amplify Hosting for the frontend.
- Amazon Cognito for authentication.
- Amazon API Gateway for REST API access.
- AWS Lambda for backend execution.
- Amazon DynamoDB for persistent storage.

The Lambda deployment requires appropriate DynamoDB permissions and backend environment variables, including the AI provider configuration.

Frontend environment variables must be available during the Vite build.

The repository includes an Amplify build configuration. AWS backend resources were configured through the AWS console for the hackathon prototype.

## 17. Known Limitations and Future Scope

WarmBridge AI is a functional hackathon prototype.

Current limitations include:

- Synthetic demonstration data rather than a live shelter network.
- Manually provisioned users and collection point records.
- DynamoDB scan-based listing operations.
- Manual dashboard refresh rather than real-time push updates.
- No automated background reservation-expiry scheduler.
- Straight-line distance estimation rather than road navigation.
- Greedy recommendations rather than globally optimized delivery routing.
- Limited AI evaluation coverage and possible extraction errors.
- Potentially overlapping AI clarification questions.
- Volunteer-confirmed delivery without independent shelter acknowledgement.

Future improvements could include indexed queries, scheduled expiry processing, real-time notifications, road routing, broader multilingual evaluation and independent delivery verification.

## 18. Demo

- Live application: https://warmbridge-ai.amplify.app/
- [Watch the WarmBridge AI Demo — AWS Winter Hacks 2026](https://youtu.be/PgSBwM4ZrRw)

Authentication is required to access role-specific dashboards. Demonstration accounts are provisioned privately.

The recorded demonstration covers the donation lifecycle, concurrency protection, changing shelter requirements, resource reallocation, multilingual AI assistance and verified test results.


## 19. Acknowledgements

Built for AWS Winter Hacks 2026, organized by WeMakeDevs and AWS Builder Center.

The project uses AWS cloud services, Google Gemini, React, Vite, Tailwind CSS, Zod and other open-source dependencies.

ChatGPT was used as an AI-assisted development tool for planning, implementation guidance, debugging, test design and documentation.

## 20. Developer

**Mangina Leelavathi Satya Krishna Priya**

Computer Science and Engineering

Aditya Institute of Technology and Management

GitHub: https://github.com/Leelavathi-Mangina


---

WarmBridge AI — Connecting winter donations with changing shelter needs through reliable transactions and human-reviewed AI assistance.