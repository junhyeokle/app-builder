// Sampling settings, in one place, so the "same input, same output" principle
// recorded in ROADMAP.md (2026-10-10) is actually implemented rather than just
// declared. It was declared and then never implemented: all five Gemini call
// sites ran at the API default (high) temperature for a month, which made
// "the same prompt gives a different app each time" the expected behaviour of
// the code, not a bug in it.
//
// Measured, not assumed - and the honest result is that this gets us closer
// but does NOT deliver the principle as written. Generating the same spec
// twice with temperature 0 + topK 1: 2 of 4 generated files came out
// byte-identical, 2 still differed. One difference was purely cosmetic (a
// method chain wrapped across lines vs on one line); the other was
// FUNCTIONAL - one run rendered the item quantity next to the name, the other
// did not. Adding topK: 1 on top of temperature 0 changed nothing, so the
// residual variance is server-side, not sampling we control.
//
// So: "same input, same output" is now implemented as far as this API allows,
// and should not be described as achieved. Closing the gap further would mean
// a seed, which @google/generative-ai 0.24.1 does not expose (the newer
// @google/genai package does) - worth revisiting if reproducibility becomes
// load-bearing rather than aspirational.

// Code generation, modification, and repair. Determinism is unambiguously
// right here: this output is the deliverable, and "it compiled last time but
// not this time" is the exact instability the principle is about.
// topK: 1 on top of temperature 0 forces greedy decoding - always the single
// highest-probability token - which is as close to reproducible as this SDK
// allows. There is no `seed` field in @google/generative-ai 0.24.1, so that
// stronger guarantee is not available without changing SDKs.
const DETERMINISTIC = { temperature: 0, topK: 1 };

// The requirement-discovery conversations (analyze.js, freeform-analyze.js).
// Also 0, by the same principle - the same answer from the user should lead to
// the same next question, and a conversation that wanders is no more desirable
// than an app that does.
//
// The known risk of 0 in a multi-turn conversation is verbatim repetition: if
// the state still points at the same unresolved item, the model re-asks it in
// exactly the same words rather than rephrasing. That is worth watching, but
// note the repetition already observed (asking about the chat feature on three
// consecutive turns) was NOT a sampling artifact - the user genuinely had not
// answered it, and the model correctly saw it as still open. If conversations
// start feeling mechanical, raise this one rather than the deterministic set.
const CONVERSATIONAL = { temperature: 0, topK: 1 };

module.exports = { DETERMINISTIC, CONVERSATIONAL };
