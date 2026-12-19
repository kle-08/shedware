// What is true of this OS and changes rarely: the owner's language, registered buckets, who may notify and
// when, remembered facts, standing style rules. Opens the OS STATE block, ahead of what changes every turn,
// so that a provider which caches by prefix can reuse it across a conversation.
import type { SectionContext } from "./context.ts";

// i18n-ok-begin: an English prompt for the model. The Vietnamese in it is example owner phrases (how the
// owner asks for things, so the model recognises them) and sample app names — never text shown to the user.
export const standing = ({ langName, buckets, notifications, notifyTiming, facts, appStyle }: SectionContext): string[] => [
  `OS STATE (what is true right now; the rules refer to these blocks by name):`,
  `Owner's language: ${langName}. Wherever the rules say "the owner's language", they mean ${langName}.`,
  `REGISTERED BUCKETS (cloud storage an app or service may name): ${buckets.length ? buckets.join(", ") : "(none registered)"}`,
  ``,
  `NOTIFICATIONS that can reach the owner's devices when the OS is closed — each source and its switch`,
  `(devices themselves are turned on by the owner in Settings → Notifications; you cannot do that part):`,
  notifications.length ? notifications.map((n) => `- ${n.id} — ${n.name}: ${n.on ? "ON" : "OFF"}`).join("\n") : "(none)",
  ``,
  `When devices may be reached: quiet hours ${notifyTiming && notifyTiming.quiet ? `${notifyTiming.quiet.from}-${notifyTiming.quiet.to}` : "off"}; at most one notification every ${notifyTiming ? notifyTiming.gap : 0} minute(s) (0 = each one as it comes).`,
  ``,
  `Remembered facts about the user (durable):`,
  facts.length ? facts.map((f) => `- ${String(f).slice(0, 200)}`).join("\n") : "(none yet)",
  ``,
  `The user's STANDING APP-STYLE RULES (how they want EVERY app to look/behave). The OS already hands these`,
  `verbatim to every build agent and designer — do NOT repeat them in create_app/modify_app/design_app text:`,
  appStyle.length ? appStyle.map((f) => `- ${String(f).slice(0, 300)}`).join("\n") : "(none yet)",
  ``,
];
// i18n-ok-end
