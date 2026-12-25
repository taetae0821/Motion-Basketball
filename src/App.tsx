import { useCallback, useEffect, useState } from 'react'
import './App.css'
import { CalibrationScreen } from './components/CalibrationScreen'
import { OneOnOneScreen } from './components/OneOnOneScreen'
import { PlayScreen } from './components/PlayScreen'
import { StartScreen } from './components/StartScreen'
import { loadSettings, saveSettings, type Settings } from './settings'
import { WebcamSession } from './tracking/webcamSession'

type Screen = 'start' | 'calibration' | 'play'

function App() {
  const [screen, setScreen] = useState<Screen>('start')
  const [settings, setSettings] = useState<Settings>(loadSettings)
  // one webcam session for the whole app (models stay loaded between screens)
  const [session] = useState(() => new WebcamSession())

  const updateSettings = useCallback((s: Settings) => {
    setSettings(s)
    saveSettings(s)
  }, [])

  useEffect(() => {
    session.setHand(settings.hand)
  }, [session, settings.hand])

  // free the camera when it isn't needed
  useEffect(() => {
    if (screen === 'start' || (screen === 'play' && settings.inputMode === 'dev')) session.stop()
  }, [screen, settings.inputMode, session])

  // stop the camera when the page goes away; release the models when the app unmounts
  useEffect(() => {
    const onHide = () => session.stop()
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      session.dispose()
    }
  }, [session])

  if (screen === 'calibration')
    return (
      <CalibrationScreen
        session={session}
        settings={settings}
        onChange={updateSettings}
        onDone={() => setScreen('start')}
        onPlay={() => setScreen('play')}
      />
    )
  if (screen === 'play' && settings.mode === 'oneOnOne')
    return (
      <OneOnOneScreen
        key={`${settings.inputMode}-${settings.cpuLevel}`}
        session={session}
        settings={settings}
        onChange={updateSettings}
        onExit={() => setScreen('start')}
      />
    )
  if (screen === 'play')
    return (
      <PlayScreen
        key={settings.inputMode}
        session={session}
        settings={settings}
        onChange={updateSettings}
        onExit={() => setScreen('start')}
      />
    )
  return (
    <StartScreen
      settings={settings}
      onChange={updateSettings}
      onStart={() => setScreen('play')}
      onCalibrate={() => setScreen('calibration')}
    />
  )
}

export default App
