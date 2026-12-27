import os
import threading
import time
from google import genai


class GeminiProxy:
    def __init__(self, keys_env_var="GEMINI_API_KEYS"):
        raw_keys = os.environ.get(keys_env_var, "")
        self.keys = [k.strip() for k in raw_keys.split(",") if k.strip()]
        if not self.keys:
            # Fallback to single key if available
            single_key = os.environ.get("GEMINI_API_KEY", "")
            if single_key:
                self.keys = [single_key]

        self._lock = threading.Lock()
        self.current_idx = 0
        self._clients = [genai.Client(api_key=k) for k in self.keys]
        self.client = self._clients[0] if self._clients else None  # type: ignore

    def rotate(self):
        if not self._clients:
            return None
        with self._lock:
            self.current_idx = (self.current_idx + 1) % len(self._clients)
            self.client = self._clients[self.current_idx]
            idx = self.current_idx
            client = self.client
        print(f"🔄 [GeminiProxy] Đổi sang API Key thứ {idx + 1}...")
        return client

    @property
    def models(self):
        return self

    def generate_content(self, *args, **kwargs):
        if not self._clients:
            raise Exception("No API Keys configured!")

        max_retries = max(1, len(self._clients))  # Try each key once
        last_exception = None

        for _ in range(max_retries):
            with self._lock:
                idx = self.current_idx
                client = self._clients[idx]
            try:
                return client.models.generate_content(*args, **kwargs)
            except Exception as e:
                err_msg = str(e).lower()
                last_exception = e
                # Check for rate limit, quota, 429
                if "429" in err_msg or "quota" in err_msg or "rate limit" in err_msg or "exhausted" in err_msg:
                    print(f"⚠️ API Key {idx + 1} bị limit. Đang đổi key...")
                    self.rotate()
                    time.sleep(0.25)
                else:
                    raise e

        raise Exception(f"❌ Tất cả API Keys đều đã bị Rate Limit hoặc hết Quota! Lỗi cuối: {last_exception}")
