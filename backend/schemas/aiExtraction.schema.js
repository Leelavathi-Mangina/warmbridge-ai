const { z } = require("zod");

// Validate the shelter's free-text input.
const aiExtractionInputSchema = z.strictObject({
  text: z.string().trim().min(3).max(1000),
});

// Validate each AI-extracted item.
const extractedItemSchema = z.strictObject({
  itemType: z.enum(["BLANKET", "JACKET"]),

  quantity: z.number().int().positive().max(100000).nullable(),

  sizeCategory: z.enum([
    "CHILD",
    "ADULT",
    "GENERAL",
    "UNKNOWN",
  ]),
});

// Validate the complete AI response.
const aiExtractionOutputSchema = z.strictObject({
  items: z.array(extractedItemSchema).max(20),

  requiresClarification: z.boolean(),

  clarificationQuestions: z.array(
    z.string().trim().min(1).max(300)
  ).max(10),

  unsupportedItems: z.array(
    z.string().trim().min(1).max(200)
  ).max(20),
});

module.exports = {
  aiExtractionInputSchema,
  extractedItemSchema,
  aiExtractionOutputSchema,
};