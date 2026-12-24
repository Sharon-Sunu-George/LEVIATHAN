from core.gateway.base import BaseProvider
from core.gateway.freellmapi import FREELLMAPI_MODEL_PREFIX, FreeLLMAPIProvider
from core.gateway.ollama import OllamaProvider


class ModelGateway:
    """Registry and router for model providers."""

    def __init__(self):
        self._providers: dict[str, BaseProvider] = {}
        # Default local provider
        self.register_provider("ollama", OllamaProvider())
        # Additional OpenAI-compatible provider (reuses existing Windows DPAPI key in memory)
        self.register_provider("freellmapi", FreeLLMAPIProvider())

    def register_provider(self, name: str, provider: BaseProvider) -> None:
        self._providers[name] = provider

    def get_provider(self, name: str) -> BaseProvider | None:
        return self._providers.get(name)

    def get_provider_for_model(self, model: str) -> BaseProvider:
        """Resolve the appropriate provider for a given model.
        
        Routes `freellmapi:<model_id>` to FreeLLMAPIProvider and keeps all
        existing local models routed to OllamaProvider.
        """
        if model.startswith(FREELLMAPI_MODEL_PREFIX):
            return self._providers["freellmapi"]
        return self._providers["ollama"]


# Global gateway singleton
gateway = ModelGateway()

