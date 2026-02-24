import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Square, Sun, Moon, Compass, Navigation, AlertCircle, Plus, Minus, Search, Shuffle } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const cityConfigs = {
  Toronto: { 
    center: [43.6532, -79.3832], 
    zoom: 17, 
    bounds: { n: 43.72, s: 43.60, w: -79.45, e: -79.30 }, 
    defaultSpeed: 50 
  },
  Manhattan: { 
    center: [40.7831, -73.9712], 
    zoom: 17, 
    bounds: { n: 40.83, s: 40.71, w: -74.02, e: -73.94 }, 
    defaultSpeed: 45 
  }
};

const getRandomCoords = (bounds) => ({
  lat: Math.random() * (bounds.n - bounds.s) + bounds.s,
  lng: Math.random() * (bounds.e - bounds.w) + bounds.w
});

const getDist = (p1, p2) => {
  const R = 6371e3;
  const lat1 = p1.lat * (Math.PI / 180);
  const lat2 = p2.lat * (Math.PI / 180);
  const dLat = (p2.lat - p1.lat) * (Math.PI / 180);
  const dLng = (p2.lng - p1.lng) * (Math.PI / 180);
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
};

const getBearing = (p1, p2) => {
  const l1 = p1.lat * (Math.PI/180), l2 = p2.lat * (Math.PI/180);
  const dl = (p2.lng - p1.lng) * (Math.PI/180);
  const y = Math.sin(dl) * Math.cos(l2);
  const x = Math.cos(l1) * Math.sin(l2) - Math.sin(l1) * Math.cos(l2) * Math.cos(dl);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
};

const getAngleDiff = (a, b) => {
  let d = (b - a) % 360;
  if (d < -180) d += 360;
  if (d > 180) d -= 360;
  return d;
};

const lerpAngle = (s, e, a) => (s + getAngleDiff(s, e) * a + 360) % 360;
const lerp = (s, e, a) => s + (e - s) * a;

export default function App() {
  const [city, setCity] = useState('Toronto');
  const [mode, setMode] = useState('short');
  const [theme, setTheme] = useState('dark');
  const [isPlaying, setIsPlaying] = useState(false);
  
  const [hud, setHud] = useState({ speed: 0, heading: 0, street: 'Idle', nextTurn: '' });
  const [debugOverlay, setDebugOverlay] = useState({ currentHeading: 0, rotateZ: 0 });
  
  const [startAddr, setStartAddr] = useState('');
  const [endAddr, setEndAddr] = useState('');
  const [msgBox, setMsgBox] = useState(null);

  const mapRef = useRef(null);
  const cameraRigRef = useRef(null);
  const mapContainerRef = useRef(null);
  const pathLineRef = useRef(null);
  
  const animRef = useRef({
    route: [], steps: [], currentStepIdx: 0, pointIdx: 0, 
    lat: 0, lng: 0, targetHeading: 0, currentHeading: 0,
    speedMps: 0, targetMps: 0,
    lastTime: 0, reqId: null, running: false, mode: 'short', passedDist: 0,
    manualControl: false, cinematicTime: 0
  });

  const showMessage = (text, type = 'error', duration = 3000) => {
    setMsgBox({ text, type });
    setTimeout(() => {
      setMsgBox(current => current?.text === text ? null : current);
    }, duration);
  };

  useEffect(() => {
    if (!mapRef.current && mapContainerRef.current) {
      mapRef.current = L.map(mapContainerRef.current, {
        zoomControl: false, attributionControl: false, dragging: false, 
        scrollWheelZoom: false, doubleClickZoom: false, keyboard: false,
        inertia: false, preferCanvas: false, zoomAnimation: false,
        markerZoomAnimation: false, fadeAnimation: false
      });
      mapRef.current.setView(cityConfigs[city].center, cityConfigs[city].zoom);
    }
  }, []);

  useEffect(() => {
    if(!mapRef.current) return;
    mapRef.current.eachLayer(l => { if(l instanceof L.TileLayer) l.remove(); });
    
    // Light=Voyager, Dark=Positron (light_all) + CSS invert
    const url = theme === 'dark' 
      ? 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png'
      : 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
    
    L.tileLayer(url, {
      className: theme === 'dark' ? 'map-tiles-dark' : ''
    }).addTo(mapRef.current);
  }, [theme]);

  const geocode = async (query) => {
    const { n, s, w, e } = cityConfigs[city].bounds;
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&bounded=1&viewbox=${w},${n},${e},${s}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data && data.length > 0) {
      return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
    }
    return null;
  };

  const fetchRouteData = async (pts) => {
    const url = `https://router.project-osrm.org/route/v1/driving/${pts[0].lng},${pts[0].lat};${pts[1].lng},${pts[1].lat}?overview=full&geometries=geojson&steps=true`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.code !== 'Ok') throw new Error('Route mapped completely out of bounds or unavailable.');
    return {
      coordinates: data.routes[0].geometry.coordinates.map(c => ({ lat: c[1], lng: c[0] })),
      steps: data.routes[0].legs[0].steps
    };
  };

  const applyEngineState = () => {
    const st = animRef.current;
    if (mapRef.current && cameraRigRef.current) {
      // 1) Leaflet 루트에는 3D transform이 없으며, 크기/위치(setView)만 역할함.
      mapRef.current.setView([st.lat, st.lng], cityConfigs[city].zoom, { animate: false });
      
      const speedKmh = st.speedMps * 3.6;
      const zoomWarp = Math.min(0.22, speedKmh * 0.0012); 
      const scale = 2.0 - zoomWarp; 
      
      const shakeX = (Math.random() - 0.5) * (st.speedMps * 0.05);
      const shakeY = (Math.random() - 0.5) * (st.speedMps * 0.05);

      // 4) heading 회전식은 한 가지로 고정 (+180 및 조건부 전부 제거)
      const rotateZ = -st.currentHeading;

      // 2) 새 cameraRig wrapper에만 transform 적용
      // 주행 중 rotateX는 고정 78deg.
      cameraRigRef.current.style.transform = `perspective(800px) rotateX(78deg) rotateZ(${rotateZ}deg) scale(${scale}) translate(${shakeX}px, ${shakeY}px)`;
    }
  };

  const gameLoop = useCallback((time) => {
    const st = animRef.current;
    if (!st.running) return;
    
    if (!st.lastTime) st.lastTime = time;
    const dt = Math.min((time - st.lastTime) / 1000, 0.1);
    st.lastTime = time;
    st.cinematicTime += dt;

    let accD = 0;
    let distToNextTurn = Infinity;
    let hStreet = 'Road';
    let hTurn = '';

    for(let i=0; i < st.steps.length; i++) {
        accD += st.steps[i].distance;
        if(accD > st.passedDist) {
            hStreet = st.steps[i].name || hStreet;
            st.currentStepIdx = i;
            distToNextTurn = accD - st.passedDist;
            if(i < st.steps.length - 1) {
               hTurn = st.steps[i+1].maneuver?.modifier || st.steps[i+1].maneuver?.type || '';
            }
            break;
        }
    }

    if (!st.manualControl) {
      let baseMps = st.mode === 'short' ? 25 : 15;
      if (st.mode === 'short' && st.cinematicTime < 3.0) {
         baseMps = 35; // 126km/h
      }

      st.targetMps = baseMps;
      if (distToNextTurn < 50) {
          st.targetMps = Math.max(5, baseMps * (distToNextTurn / 50)); 
      }
    }

    st.speedMps = lerp(st.speedMps, st.targetMps, dt * (st.mode === 'short' && st.cinematicTime < 3.0 ? 3.0 : 1.5));
    let movementDist = Math.max(0.01, st.speedMps * dt);

    let { pointIdx, lat, lng } = st;
    let segDist = 0;
    
    while(movementDist > 0 && pointIdx < st.route.length - 1) {
      const p1 = { lat, lng };
      const p2 = st.route[pointIdx + 1];
      segDist = getDist(p1, p2);
      
      if (movementDist >= segDist) {
        movementDist -= segDist;
        st.passedDist += segDist;
        pointIdx++;
        if(pointIdx < st.route.length - 1) {
           lat = st.route[pointIdx].lat;
           lng = st.route[pointIdx].lng;
        } else {
           lat = p2.lat;
           lng = p2.lng;
        }
      } else {
        const r = movementDist / segDist;
        lat = lerp(p1.lat, p2.lat, r);
        lng = lerp(p1.lng, p2.lng, r);
        st.passedDist += movementDist;
        movementDist = 0; 
      }
    }

    if (pointIdx >= st.route.length - 1) {
        if (st.mode === 'long') {
            triggerRouting(true);
            return;
        } else {
           stopAutopilot(false);
           showMessage('Arrived at destination.', 'info');
           return;
        }
    }

    const nextTarget = st.route[pointIdx + 1];
    if (nextTarget && segDist > 2) {
         st.targetHeading = getBearing({lat, lng}, nextTarget);
    }
    
    const smoothFactor = Math.max(1.0, 4.5 - (st.speedMps * 0.05));
    st.currentHeading = lerpAngle(st.currentHeading, st.targetHeading, dt * smoothFactor);
    
    st.lat = lat;
    st.lng = lng;
    st.pointIdx = pointIdx;

    applyEngineState();

    const hSpeed = Math.round(st.speedMps * 3.6);
    setHud(prev => {
        if(prev.speed !== hSpeed || prev.street !== hStreet || prev.nextTurn !== hTurn) {
           return { speed: hSpeed, street: hStreet, nextTurn: hTurn, heading: Math.round(st.currentHeading) }
        }
        return prev;
    });

    // 6) 디버그 오버레이 업데이트
    setDebugOverlay({
        currentHeading: st.currentHeading,
        rotateZ: -st.currentHeading
    });

    st.reqId = requestAnimationFrame(gameLoop);
  }, [city, applyEngineState]);

  const triggerRouting = async (isRandom = false) => {
    try {
      if(!isPlaying) setHud(h => ({...h, street: 'Calculating Route...'}));
      setIsPlaying(true);
      
      let pts = [];
      if (isRandom) {
        const cConfig = cityConfigs[city];
        pts = [getRandomCoords(cConfig.bounds), getRandomCoords(cConfig.bounds)];
      } else {
        if (!startAddr || !endAddr) {
          showMessage('Please enter both start and end addresses.');
          setIsPlaying(false);
          return;
        }
        const p1 = await geocode(startAddr);
        const p2 = await geocode(endAddr);
        if (!p1 || !p2) {
          showMessage('Could not locate standard address within bounds.');
          setIsPlaying(false);
          return;
        }
        pts = [p1, p2];
      }
      
      const routeData = await fetchRouteData(pts);
      const st = animRef.current;
      
      st.route = routeData.coordinates;
      st.steps = routeData.steps;
      st.lat = routeData.coordinates[0].lat;
      st.lng = routeData.coordinates[0].lng;
      st.pointIdx = 0;
      st.currentStepIdx = 0;
      st.passedDist = 0;
      st.speedMps = 0;
      st.currentHeading = getBearing(routeData.coordinates[0], routeData.coordinates[1]);
      st.targetHeading = st.currentHeading;
      st.mode = mode;
      st.running = true;
      st.lastTime = 0;
      st.cinematicTime = 0;
      st.manualControl = false;

      if(mapRef.current) {
        if(pathLineRef.current) pathLineRef.current.remove();
        pathLineRef.current = L.polyline(st.route, { color: '#0ea5e9', weight: 14, opacity: 0.85, lineJoin: 'round' }).addTo(mapRef.current);
        mapRef.current.setView([st.lat, st.lng], cityConfigs[city].zoom);
      }

      cancelAnimationFrame(st.reqId);
      st.reqId = requestAnimationFrame(gameLoop);

    } catch(err) {
      showMessage(err.message || 'Routing Error.');
      setIsPlaying(false);
    }
  };

  const stopAutopilot = (resetView = true) => {
    setIsPlaying(false);
    animRef.current.running = false;
    cancelAnimationFrame(animRef.current.reqId);
    
    if(resetView && cameraRigRef.current && mapRef.current) {
        cameraRigRef.current.style.transform = `perspective(none) rotateX(0deg) rotateZ(0deg) scale(1)`;
        mapRef.current.setView(cityConfigs[city].center, cityConfigs[city].zoom);
    }
  };

  const handleAccel = () => {
    animRef.current.manualControl = true;
    animRef.current.targetMps += 2.5; 
  };

  const handleBrake = () => {
    animRef.current.manualControl = true;
    animRef.current.targetMps = Math.max(0, animRef.current.targetMps - 2.5);
  };

  useEffect(() => {
    return () => cancelAnimationFrame(animRef.current.reqId);
  }, []);

  const isDark = theme === 'dark';

  return (
    <div className={`relative w-full h-screen overflow-hidden ${isDark ? 'bg-[#050505] text-white' : 'bg-sky-50 text-gray-900'}`}>
      
      {/* 6) 디버그 오버레이 추가 (개발용) */}
      {isPlaying && (
        <div className="absolute top-4 left-4 bg-black/80 text-lime-400 font-mono text-xs p-3 rounded-lg border border-lime-400/30 z-50 pointer-events-none drop-shadow-xl backdrop-blur-md">
          <div className="font-bold text-white mb-1">=== CAMERA RIG DEBUG ===</div>
          <div>currentHeading : {debugOverlay.currentHeading.toFixed(1)}°</div>
          <div>rotateZ        : {debugOverlay.rotateZ.toFixed(1)}°</div>
          <div>rotateX        : 78.0° (Fixed)</div>
          <div className="mt-3 text-center border-t border-lime-400/30 pt-2 text-white">
            <div className="font-bold text-xl mb-0.5 leading-none text-lime-400">↑</div>
            <div className="font-bold tracking-wider">FORWARD</div>
          </div>
        </div>
      )}

      {/* Sky Horizon Gradient Overlay */}
      <div className={`absolute inset-x-0 top-0 h-[45vh] bg-gradient-to-b ${isDark ? 'from-[#000000] via-[#09090b] to-transparent' : 'from-sky-300 via-sky-200 to-transparent'} z-0 pointer-events-none`} />

      {/* 2) cameraRig wrapper: 3D Transform은 여기서만 처리 */}
      {/* 5) 차량 앵커와 카메라 앵커를 100% 동일 좌표로 강제 (top 75%, left 50%, origin 50% 50%) */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
         <div 
           ref={cameraRigRef}
           className="absolute top-[75%] left-[50%] w-[300vw] h-[300vh] -ml-[150vw] -mt-[150vh] pointer-events-auto"
           style={{ 
             transformOrigin: '50% 50%', 
             transformStyle: 'preserve-3d', 
             backfaceVisibility: 'hidden',
             willChange: 'transform'
           }}
         >
           {/* 1) mapContainerRef: Leaflet 전용 (회전/원근 없음) */}
           <div ref={mapContainerRef} className="absolute inset-0 w-full h-full bg-transparent" />
         </div>
      </div>

      {/* 5) 차량 앵커 (top: 75%, left: 50%, -translate-x-50%, -translate-y-50% -> Center Match) */}
      <div className="absolute top-[75%] left-[50%] -translate-x-[50%] -translate-y-[50%] z-10 pointer-events-none drop-shadow-[0_20px_30px_rgba(0,0,0,0.85)]">
          <div className="w-14 h-[84px] bg-gradient-to-b from-gray-700 to-gray-500 dark:from-zinc-800 dark:to-zinc-600 rounded-[24px] border border-white/20 shadow-[-5px_30px_60px_rgba(0,0,0,0.7)] relative flex justify-center backdrop-blur-sm">
             {/* Rear windshield */}
             <div className="absolute top-3 w-10 h-7 bg-black/80 rounded-[10px] shadow-inner" />
             {/* Tail lights */}
             <div className="absolute bottom-2 left-2 w-3.5 h-1.5 bg-red-600 rounded-full shadow-[0_0_15px_red]" />
             <div className="absolute bottom-2 right-2 w-3.5 h-1.5 bg-red-600 rounded-full shadow-[0_0_15px_red]" />
             {/* Front Headlight Beams */}
             {isDark && (
               <>
                 <div className="absolute -top-[160px] -left-1 w-[40px] h-[170px] bg-gradient-to-t from-white/10 to-transparent blur-[12px] -skew-x-[25deg] origin-bottom pointer-events-none mix-blend-screen" />
                 <div className="absolute -top-[160px] -right-1 w-[40px] h-[170px] bg-gradient-to-t from-white/10 to-transparent blur-[12px] skew-x-[25deg] origin-bottom pointer-events-none mix-blend-screen" />
               </>
             )}
          </div>
      </div>

      {/* --- UI Layer --- */}
      <div className="absolute inset-0 z-30 pointer-events-none flex flex-col justify-between p-4 safe-area-inset-top safe-area-inset-bottom">
        
        {msgBox && (
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-auto">
             <div className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl text-white shadow-2xl ${msgBox.type === 'error' ? 'bg-red-500/90 backdrop-blur-md' : 'bg-green-500/90 backdrop-blur-md'}`}>
               <AlertCircle className="w-5 h-5" />
               <span className="font-bold text-sm tracking-wide">{msgBox.text}</span>
             </div>
          </div>
        )}

        {/* --- IDLE SETUP MENU --- */}
        {!isPlaying ? (
          <div className="w-full h-full flex flex-col items-center justify-center pointer-events-none pt-12 pb-[15vh]">
            <div className={`pointer-events-auto backdrop-blur-3xl border ${isDark ? 'bg-black/50 border-zinc-700/50 shadow-[0_0_80px_rgba(0,0,0,0.9)]' : 'bg-white/70 border-white shadow-[0_10px_60px_rgba(0,0,0,0.2)]'} rounded-[32px] p-6 w-[92%] max-w-sm flex flex-col gap-4 transform transition-all`}>
                
                <div className="flex items-center justify-between mb-2">
                  <h1 className="text-2xl font-black tracking-tighter drop-shadow-sm">GO-DRIVE</h1>
                  <button onClick={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} className="p-2.5 bg-white/5 hover:bg-white/10 rounded-full transition-all">
                    {isDark ? <Sun className="w-5 h-5 text-yellow-500"/> : <Moon className="w-5 h-5 text-slate-800"/>}
                  </button>
                </div>

                <div className="flex flex-col gap-1.5">
                  <select 
                    className={`w-full ${isDark ? 'bg-white/10 text-white' : 'bg-black/5 text-black'} px-4 py-3.5 rounded-2xl text-sm font-semibold outline-none cursor-pointer border border-white/5 hover:bg-white/20 transition-colors`}
                    value={city} onChange={e => setCity(e.target.value)}
                  >
                     {Object.keys(cityConfigs).map(c => <option key={c} value={c} className="text-black">{c}</option>)}
                  </select>
                </div>

                <div className="flex gap-2">
                   <button onClick={() => setMode('short')} className={`flex-1 py-3 text-xs font-bold rounded-2xl transition-all ${mode === 'short' ? 'bg-blue-500 text-white shadow-lg' : 'bg-white/5 hover:bg-white/10 text-gray-400'}`}>30s Short</button>
                   <button onClick={() => setMode('long')} className={`flex-1 py-3 text-xs font-bold rounded-2xl transition-all ${mode === 'long' ? 'bg-blue-500 text-white shadow-lg' : 'bg-white/5 hover:bg-white/10 text-gray-400'}`}>Long Loop</button>
                </div>

                <div className="h-px bg-white/10 w-full my-2"></div>

                <div className="flex flex-col gap-2">
                   <input type="text" placeholder="Start Address (e.g., CN Tower)" value={startAddr} onChange={e=>setStartAddr(e.target.value)} className={`w-full ${isDark ? 'bg-white/5' : 'bg-white'} px-4 py-3.5 rounded-2xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500 border border-transparent shadow-inner`} />
                   <input type="text" placeholder="Local End Address" value={endAddr} onChange={e=>setEndAddr(e.target.value)} className={`w-full ${isDark ? 'bg-white/5' : 'bg-white'} px-4 py-3.5 rounded-2xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500 border border-transparent shadow-inner`} />
                </div>

                <div className="flex gap-2 mt-2">
                  <button onClick={() => triggerRouting(false)} className="flex-[3] bg-blue-500 hover:bg-blue-600 text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg shadow-blue-500/30 active:scale-[0.98] transition-transform">
                    <Search className="w-5 h-5 text-blue-200" /> Start Route
                  </button>
                  <button onClick={() => triggerRouting(true)} className="flex-[1] bg-purple-500 hover:bg-purple-600 text-white font-bold py-4 rounded-2xl flex items-center justify-center gap-2 shadow-lg shadow-purple-500/30 active:scale-[0.98] transition-transform" title="Random Route">
                    <Shuffle className="w-5 h-5 text-purple-200" />
                  </button>
                </div>
            </div>
          </div>
        ) : (
          
          /* --- DRIVING STATE: Cinematic Minimal HUD --- */
          <div className="w-full h-full flex flex-col justify-end pointer-events-none pb-4 lg:pb-8 relative">
             
             {/* Minimal Manual Controls Layout (Middle-Right Safe-Area) */}
             <div className="absolute right-4 bottom-28 md:bottom-32 pointer-events-auto flex flex-col gap-2 z-40">
                 <button onClick={() => stopAutopilot(true)} className="bg-white/10 backdrop-blur-xl hover:bg-red-500 border border-white/10 text-white p-3.5 rounded-2xl shadow-2xl transition-all mb-4 active:scale-95"><Square className="w-5 h-5" fill="currentColor"/></button>
                 <button onPointerDown={handleAccel} className="bg-black/40 backdrop-blur-xl hover:bg-green-500 border border-white/10 text-white p-4 rounded-2xl shadow-2xl active:scale-95 transition-all"><Plus className="w-6 h-6"/></button>
                 <button onPointerDown={handleBrake} className="bg-black/40 backdrop-blur-xl hover:bg-red-500 border border-white/10 text-white p-4 rounded-2xl shadow-2xl active:scale-95 transition-all"><Minus className="w-6 h-6"/></button>
             </div>

             {/* Minimal Bottom Info Bar (Glassmorphism Pill) */}
             <div className="w-[92%] max-w-lg mx-auto pointer-events-auto">
                <div className={`backdrop-blur-3xl border ${isDark ? 'bg-[#09090b]/80 border-white/10 shadow-[0_20px_60px_rgba(0,0,0,0.9)]' : 'bg-white/90 border-black/5 shadow-[0_20px_40px_rgba(0,0,0,0.2)]'} rounded-[36px] p-2 flex items-center justify-between`}>
                   
                   {/* Speed Block */}
                   <div className="flex items-center pl-5 py-2 pr-6 border-r border-[#3f3f46]/50 shrink-0">
                      <div className="flex flex-col items-end">
                         <span className="text-4xl lg:text-5xl font-black tabular-nums tracking-tighter leading-none -mb-1">{hud.speed}</span>
                         <span className="text-[10px] lg:text-xs font-bold uppercase tracking-[0.2em] opacity-40">km/h</span>
                      </div>
                   </div>

                   {/* Street & Nav Info */}
                   <div className="flex-1 pl-5 pr-2 flex flex-col justify-center min-w-0 h-full">
                      <span className="text-[10px] font-bold uppercase tracking-widest text-[#3b82f6] leading-none mb-1">Street</span>
                      <span className="text-lg lg:text-xl font-bold truncate drop-shadow-sm leading-none">{hud.street}</span>
                   </div>

                   {/* Turn Info & Compass */}
                   <div className="flex items-center gap-3 pr-2 shrink-0">
                      <div className="flex flex-col items-center justify-center opacity-40 px-1 hidden sm:flex">
                         <Compass className="w-4 h-4 mb-0.5" />
                         <span className="text-[9px] font-mono font-bold leading-none">{hud.heading.toString().padStart(3, '0')}°</span>
                      </div>
                      
                      {hud.nextTurn && (
                         <div className="bg-[#3b82f6] text-white px-3.5 py-2.5 rounded-[24px] flex items-center gap-2 shadow-lg shadow-blue-500/25">
                           <Navigation className="w-4 h-4" />
                           <span className="text-xs font-bold capitalize whitespace-nowrap hidden min-[380px]:block">{hud.nextTurn.replace('-', ' ')}</span>
                         </div>
                      )}
                   </div>

                </div>
             </div>

          </div>
        )}

      </div>
    </div>
  );
}
