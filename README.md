# Loudness Normalizer Chrome Extension

Real-time loudness normalization to -23 LUFS for any audio playing in Chrome tabs.

## Features

- Real-time audio capture from active tab
- ITU BS.1770-compliant LUFS measurement with K-weighting filters
- Dynamic gain adjustment to normalize to -23 LUFS target
- Compressor/limiter to prevent clipping
- Low-latency processing using WebAudio API

## Installation

1. Open Chrome and navigate to `chrome://extensions/`
2. Enable "Developer mode" (toggle in top-right)
3. Click "Load unpacked"
4. Select the `loudnessNormalizer` folder
5. The extension icon will appear in your toolbar

## Usage

1. Navigate to any page with audio (YouTube, Spotify, etc.)
2. Click the extension icon
3. Click "Start Normalization"
4. Audio will be normalized to -23 LUFS in real-time
5. Click "Stop Normalization" to disable

## Technical Details

- **K-weighting**: High-shelf filter (1681.97 Hz, +3.99 dB) + High-pass filter (38.13 Hz)
- **LUFS calculation**: Momentary loudness measurement (400ms window)
- **Gain smoothing**: Exponential smoothing to prevent abrupt changes
- **Limiting**: Dynamics compressor with 20:1 ratio at -6 dB threshold
- **Latency**: <50ms typical

## Notes

- The extension requires permission to capture tab audio
- Only one tab can be normalized at a time
- Original tab audio is replaced with normalized output
