// Hard-won environment constraints, shared by every prompt that generates or
// edits code in this project.
//
// Each of these is a real failure we hit, diagnosed, and fixed - but each fix
// landed in only ONE prompt, so the knowledge did not transfer. The audit
// found freeform.js carrying five of these, generate.js one, and modify.js
// none; then modify.js reproduced the ThemedText bug that generate.js had
// been immune to for a month, failing every ADD_FIELD request and rolling
// back. Build validation caught it every time, which is the safety net
// working - but the user could never land a modification.
//
// So: one place, imported by all three prompts. A lesson learned in any
// pipeline now protects all of them, including freeform-modify.js when it
// lands.

// Apply to ANY generated React Native / Expo code here, template or freeform.
const ENV_CONSTRAINTS = `Environment constraints (each of these has actually broken a build here - they are not hypothetical):
- NEVER type a setInterval/setTimeout handle as "NodeJS.Timeout" - it does not resolve in this React Native/Expo TypeScript setup. Use "ReturnType<typeof setInterval>" / "ReturnType<typeof setTimeout>".
- NEVER use React Native's Alert.alert() for errors, confirmations or any user-facing message. The preview runs on Expo Web (react-native-web), where Alert.alert silently does nothing - the app just looks frozen. Show messages as inline UI (e.g. a <Text> with an error style).
- "StyleSheet.absoluteFillObject" does not exist on this project's StyleSheet type. Use "StyleSheet.absoluteFill".
- NEVER call "useRef<T>()" with no argument when T does not include undefined - TypeScript requires an initial value here. Use "useRef<T | null>(null)" or pass a real initial value.
- When applying a style conditionally inside a style array, make sure the condition is a real boolean, never a number that can be 0: use "count > 0 && {...}" or "!!count && {...}", never "count && {...}". A falsy 0 leaks into the array and fails the style type.
- Only import packages already installed in this project. Do not add dependencies.`;

// Applies ONLY to the template pipeline (generate.js / modify.js). Freeform
// projects do not have these components at all - freeform.js excludes src/
// from the scaffold and the model writes its own components from scratch.
const TEMPLATE_CONSTRAINTS = `- CRITICAL: the ONLY valid values for ThemedText's "type" prop are exactly: default, title, small, smallBold, subtitle, link, linkPrimary, code. This is NOT the stock Expo template's ThemedText (which has other names like "defaultSemiBold") - it is a custom component local to this project, and any other value fails TypeScript compilation. When unsure, omit the "type" prop entirely rather than guessing.`;

module.exports = { ENV_CONSTRAINTS, TEMPLATE_CONSTRAINTS };
