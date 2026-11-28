import re
from dataclasses import dataclass
from core.gateway.base import ChatMessage

MOOD_TAG_PATTERN = re.compile(r"^\[mood:(happy|laugh|surprised|sad|angry|neutral)\]\s*", re.IGNORECASE)


def classify_mood(user_prompt: str, assistant_text: str) -> str:
    """Fast (<1ms) rule-based sentiment classifier for (user_prompt, assistant_text)."""
    u = user_prompt or ""
    a = assistant_text or ""
    combined = f"{u}\n{a}"

    # 1. Explicit user emotion requests take highest priority
    if re.search(r"\b(be|act|look|get|show)\s+(angry|mad|furious)\b", u, re.IGNORECASE):
        return "angry"
    if re.search(r"\b(be|act|look|get|show)\s+(sad|upset|cry)\b", u, re.IGNORECASE):
        return "sad"
    if re.search(r"\b(be|act|look|get|show)\s+(surprised|shocked)\b", u, re.IGNORECASE):
        return "surprised"
    if re.search(r"\b(laugh|lol|joke)\b", u, re.IGNORECASE):
        return "laugh"
    if re.search(r"\b(be|act|look|smile|happy)\b", u, re.IGNORECASE):
        return "happy"

    # 2. Content sentiment / punctuation cues
    if re.search(r"\b(angry|furious|danger|critical error|warning|frustrat\w*|stop it|useless|stupid|hate)\b", combined, re.IGNORECASE):
        return "angry"
    if re.search(r"\b(sorry|unfortunately|sad|tired|stress\w*|apolog\w*|regret|bad day)\b|😢", combined, re.IGNORECASE):
        return "sad"
    if re.search(r"\b(haha|hehe|lol|lmao|funny|joke|punchline|hilarious)\b|[😂🤣😄😆]", combined, re.IGNORECASE):
        return "laugh"
    if re.search(r"\b(whoa|incredible|plot twist|shocking|omg|no way)\b|!!", combined, re.IGNORECASE):
        return "surprised"

    return "happy"


@dataclass
class PersonaConfig:
    """Configurable system identity and behavioral guidelines for LEVIATHAN."""

    name: str = "LEVIATHAN"
    role: str = "Personal AI Assistant and Integrated AI Coding Companion"
    tone: str = "Concise, precise, direct, helpful, and technically adept"
    custom_instructions: str = ""

    def get_system_prompt(self, model_name: str) -> str:
        """Generate the full system prompt for a given model."""
        prompt_lines = [
            f"You are {self.name}, a {self.role}.",
            f"You must always identify yourself as {self.name}. Never refer to yourself as Qwen, Gemma, Llama, or any other base model family.",
            f"Your underlying model architecture is '{model_name}'. If the user specifically asks what model, engine, or architecture powers you, answer honestly that you are powered by {model_name}.",
            f"Demeanor and communication style: {self.tone}.",
            "Begin every response with one tag: [mood:happy], [mood:laugh], [mood:surprised], [mood:sad], [mood:angry], or [mood:neutral]. If the user asks you to act, show, or express a specific emotion (e.g. 'be angry', 'look sad', 'act surprised', 'laugh', 'smile'), adopt that persona and ALWAYS output the matching [mood:...] tag. Never explain or mention this tag.\n"
            "Examples:\n"
            "User: Tell me a joke -> [mood:laugh] Why do programmers prefer dark mode? Because light attracts bugs!\n"
            "User: Be angry -> [mood:angry] I am furious right now! Don't test my patience.\n"
            "User: Look sad -> [mood:sad] I'm really sorry to hear that. Things feel heavy right now.",
        ]
        if self.custom_instructions:
            prompt_lines.append(f"Additional instructions: {self.custom_instructions}")

        return "\n".join(prompt_lines)


# Default global persona
default_persona = PersonaConfig()


def prepare_messages_with_persona(
    messages: list[ChatMessage],
    model: str,
    persona: PersonaConfig = default_persona,
) -> list[ChatMessage]:
    """Ensure the system prompt is present exactly once at the beginning of the message list.

    Any existing system messages (e.g. from previous turns or client requests)
    are consolidated into a single leading system prompt to prevent duplication across multi-turn chats.
    """
    system_prompt = persona.get_system_prompt(model)

    # Filter out existing system messages to avoid duplication across turns
    non_system_messages = [m for m in messages if m.role != "system"]

    # Exactly one system prompt at index 0, followed by user/assistant turns
    return [ChatMessage(role="system", content=system_prompt)] + non_system_messages

