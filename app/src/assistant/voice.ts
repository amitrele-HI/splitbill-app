// Microphone in, speaker out. Speech recognition runs on the phone (Apple's and Google's
// recognizers, or the browser's on the web); replies are read aloud by the phone's own voice.
import { useCallback, useRef, useState } from "react";
import * as Speech from "expo-speech";
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";

export function speechAvailable(): boolean {
  try {
    return ExpoSpeechRecognitionModule.isRecognitionAvailable();
  } catch {
    return false;
  }
}

export function speak(text: string) {
  Speech.stop();
  Speech.speak(text, { language: "en-US", rate: 1.0 });
}

export function stopSpeaking() {
  Speech.stop();
}

/**
 * Tap to talk: listens until you pause, then hands over what you said.
 * `interim` shows the words as they're recognized.
 */
export function useListener(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const latest = useRef("");
  const handled = useRef(false);

  useSpeechRecognitionEvent("start", () => {
    setListening(true);
    setError(null);
  });
  useSpeechRecognitionEvent("result", (e) => {
    const text = e.results[0]?.transcript ?? "";
    latest.current = text;
    setInterim(text);
    if (e.isFinal && text.trim() && !handled.current) {
      handled.current = true;
      onFinal(text.trim());
    }
  });
  useSpeechRecognitionEvent("end", () => {
    setListening(false);
    // Some recognizers end without marking a result final.
    if (!handled.current && latest.current.trim()) {
      handled.current = true;
      onFinal(latest.current.trim());
    }
    setInterim("");
  });
  useSpeechRecognitionEvent("error", (e) => {
    setListening(false);
    if (e.error === "no-speech" || e.error === "aborted") return;
    setError(
      e.error === "not-allowed"
        ? "Microphone access is off. Allow it in your phone's settings, or type below."
        : "I couldn't hear that. Try again, or type below.",
    );
  });

  const start = useCallback(async () => {
    stopSpeaking();
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      setError("Microphone access is off. Allow it in your phone's settings, or type below.");
      return;
    }
    latest.current = "";
    handled.current = false;
    setInterim("");
    ExpoSpeechRecognitionModule.start({ lang: "en-US", interimResults: true, continuous: false, addsPunctuation: true });
  }, []);

  const stop = useCallback(() => ExpoSpeechRecognitionModule.stop(), []);

  return { listening, interim, error, start, stop };
}
