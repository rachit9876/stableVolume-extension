# StableVolume (Loudness Normalizer)

**StableVolume** is a Chrome extension that performs real-time loudness normalization on the audio of your active tab. It ensures a consistent listening experience by automatically adjusting volume levels to a target of **-23 LUFS** (Loudness Units Full Scale), preventing sudden spikes in volume and clarifying quiet audio.

## Features

* **Real-time Normalization:** Automatically adjusts gain to hit a target of -23 LUFS.
* **Audio Compression:** Includes a dynamics compressor to prevent clipping and smooth out peaks.
* **Visual Monitoring:** Displays a real-time graph of Input vs. Output LUFS in the popup.
* **Background Processing:** Uses the Chrome `offscreen` API to process audio continuously, even when the popup is closed.
* **Stereo Support:** Handles channel splitting and merging to ensure accurate stereo processing.

## Technical Architecture

The extension is built using the Manifest V3 architecture. It separates the User Interface (Popup) from the logic (Background) and the heavy audio processing (Offscreen Document).

### System Data Flow

This diagram illustrates how the extension components communicate. The **Offscreen** document processes audio and pushes metrics to the **Background** script, which updates `chrome.storage`. The **Popup** simply polls this storage to update the UI without blocking the audio thread.

```mermaid
graph TD
    subgraph "Extension Components"
        UI[Popup UI]
        BG[Background Service Worker]
        OFF[Offscreen Document]
        Store[(Chrome Storage)]
    end

    subgraph "Browser"
        Tab[Active Tab Audio]
    end

    %% Flow connections
    UI -- "1. Start Capture" --> BG
    BG -- "2. Create Document" --> OFF
    OFF -- "3. Capture Stream" --> Tab
    Tab -- "Audio Stream" --> OFF
    
    %% Audio Processing Loop
    OFF -- "Process Audio" --> OFF
    
    %% Metrics Loop
    OFF -- "4. Update Metrics (LUFS)" --> BG
    BG -- "5. Save State" --> Store
    UI -.-> |"6. Poll Data (10 FPS)"| Store

```

### Audio Signal Chain

The audio processing pipeline runs entirely within `offscreen.js` using the Web Audio API. It splits the signal for measurement and processing to ensure the metering does not interfere with the audio output.

```mermaid
graph LR
    Input((Tab Source)) --> Splitter[Channel Splitter]
    
    %% Measurement Path
    Splitter -.-> |Channel 0| InputMeter[Input LUFS Meter]
    
    %% Processing Path
    Splitter ==> |L/R| Merger[Channel Merger]
    Merger ==> GainNode[Gain Node]
    
    %% Feedback Loop
    InputMeter -.-> |"Calculate Target Gain"| GainNode
    
    %% Output Path
    GainNode ==> Compressor[Dynamics Compressor]
    GainNode -.-> OutputMeter[Output LUFS Meter]
    Compressor ==> Dest((Speakers))

    style InputMeter fill:#f9f,stroke:#333,stroke-width:2px
    style OutputMeter fill:#f9f,stroke:#333,stroke-width:2px
    style GainNode fill:#bbf,stroke:#333,stroke-width:2px
    style Compressor fill:#bfb,stroke:#333,stroke-width:2px

```

## Installation

1. **Clone or Download** this repository.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** in the top right corner.
4. Click **Load unpacked**.
5. Select the `stablevolume-extension` directory.

## Usage

1. Navigate to a tab playing audio (e.g., YouTube, Spotify, or a video meeting).
2. Click the **StableVolume icon** in your Chrome toolbar.
3. Click **Start Normalization**.
4. The graph will start updating:
* **Orange Line:** Original Input Volume.
* **Blue Line:** Normalized Output Volume.
* **Green Dashed Line:** Target (-23 LUFS).


5. To stop, click **Stop Normalization** or close the tab.

## File Structure

* `manifest.json`: Extension configuration and permissions (`tabCapture`, `offscreen`, `activeTab`).
* `background.js`: Service worker. Manages the lifecycle of the offscreen document.
* `offscreen.js`: The "Audio Engine." Contains the `LUFSMeter` class, `KWeightFilter`, and the main processing loop.
* `popup.js` & `popup.html`: The frontend UI that visualizes the data stored in `chrome.storage`.

## License

Distributed under the **MIT License**. See `LICENSE` for more information.

> **Copyright (c) 2025 Rachit Pandey**
