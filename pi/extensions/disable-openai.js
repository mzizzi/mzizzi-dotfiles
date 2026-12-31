export default function disableOpenAI(pi) {
  // An explicit catalog replaces Pi's built-in models without changing stored credentials.
  pi.registerProvider("openai", { models: [] });
}
