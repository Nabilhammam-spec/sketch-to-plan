// Orbitable 3D model of the floors. Views can be captured onto the A4 sheet.
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { useStore } from '../store';
import { useSolved } from '../actions';
import { buildScene, type SceneOpts } from '../scene3d';

interface Ctx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  model: THREE.Group | null;
  box: THREE.Box3;
}

export function ThreeView() {
  const project = useStore((s) => s.project);
  const solved = useSolved();
  const host = useRef<HTMLDivElement>(null);
  const ctx = useRef<Ctx | null>(null);
  const maxLevel = Math.max(0, ...solved.floors.map((f) => f.level?.order ?? 0));
  const [opts, setOpts] = useState<SceneOpts>({ upToLevel: 99, roof: false, furniture: true });
  const [err, setErr] = useState<string | null>(null);

  // one-time renderer setup
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch (e) {
      setErr('3D is unavailable on this computer (WebGL could not start).');
      return;
    }
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xeef1f4);
    const camera = new THREE.PerspectiveCamera(40, 1, 6, 60000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    scene.add(new THREE.HemisphereLight(0xffffff, 0xb0a89a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-1500, 2500, 2000);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = sc.bottom = -1500;
    sc.right = sc.top = 1500;
    sc.near = 100;
    sc.far = 8000;
    scene.add(sun);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(6000, 48), new THREE.MeshStandardMaterial({ color: 0xdfe6da, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -14;
    ground.receiveShadow = true;
    scene.add(ground);
    ctx.current = { renderer, scene, camera, controls, model: null, box: new THREE.Box3() };

    const resize = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    let raf = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      ctx.current = null;
    };
  }, []);

  // rebuild the model when the project or options change
  const first = useRef(true);
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (c.model) {
      c.scene.remove(c.model);
      c.model.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
    const { group, box } = buildScene(project, solved, opts);
    c.scene.add(group);
    c.model = group;
    c.box = box;
    if (first.current) {
      first.current = false;
      preset('iso');
    }
  }, [project, solved, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  const preset = (v: 'iso' | 'iso2' | 'front' | 'top') => {
    const c = ctx.current;
    if (!c) return;
    const ctr = c.box.getCenter(new THREE.Vector3());
    const size = c.box.getSize(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z) * 1.25 + 120;
    const dirs = { iso: new THREE.Vector3(-0.8, 0.65, 1), iso2: new THREE.Vector3(0.9, 0.6, -0.9), front: new THREE.Vector3(0, 0.12, 1), top: new THREE.Vector3(0, 1, 0.001) };
    c.camera.position.copy(ctr.clone().add(dirs[v].normalize().multiplyScalar(r)));
    c.controls.target.copy(ctr);
    c.controls.update();
  };

  const capture = () => {
    const c = ctx.current;
    if (!c) return;
    c.renderer.render(c.scene, c.camera);
    const dataUrl = c.renderer.domElement.toDataURL('image/jpeg', 0.9);
    const n = (project.images3d?.length ?? 0) + 1;
    useStore.getState().update((p) => {
      p.images3d = [...(p.images3d ?? []), { label: `3D VIEW ${n}`, dataUrl }];
    });
    useStore.getState().toast(`Captured — it will print on the 3D views sheet (A4.0).`, 'ok');
  };

  const shots = project.images3d ?? [];
  const levels = useMemo(() => solved.floors.map((f) => ({ order: f.level?.order ?? 0, name: f.name })), [solved]);

  if (!solved.floors.length)
    return (
      <div className="empty-state">
        <h2>No floor plans yet</h2>
        <p className="muted">The 3D model is built from floor plans. Import a floor plan sketch to see it here.</p>
      </div>
    );

  return (
    <div className="three">
      <div className="sheets-bar">
        <label className="field inline">
          <span>Show</span>
          <select value={Math.min(opts.upToLevel, maxLevel)} onChange={(e) => setOpts({ ...opts, upToLevel: Number(e.target.value) })}>
            {levels.map((l) => (
              <option key={l.order} value={l.order}>
                up to {l.name}
              </option>
            ))}
          </select>
        </label>
        <label className="check small">
          <input type="checkbox" checked={opts.roof} onChange={(e) => setOpts({ ...opts, roof: e.target.checked })} /> roof
        </label>
        <label className="check small">
          <input type="checkbox" checked={opts.furniture} onChange={(e) => setOpts({ ...opts, furniture: e.target.checked })} /> furniture
        </label>
        <div className="btnrow">
          <button className="small" onClick={() => preset('iso')}>
            Front-left
          </button>
          <button className="small" onClick={() => preset('iso2')}>
            Rear-right
          </button>
          <button className="small" onClick={() => preset('front')}>
            Front
          </button>
          <button className="small" onClick={() => preset('top')}>
            Top
          </button>
        </div>
        <div className="grow" />
        <button className="primary" onClick={capture}>
          Capture view for sheets
        </button>
      </div>
      <div className="three-body">
        <div className="three-canvas" ref={host}>
          {err && <div className="err pad">{err}</div>}
          <div className="hint">Drag to orbit · right-drag to pan · wheel to zoom</div>
        </div>
        {shots.length > 0 && (
          <div className="shots">
            <h4>Captured ({shots.length})</h4>
            {shots.map((s, i) => (
              <div key={i} className="shot">
                <img src={s.dataUrl} alt="" />
                <input
                  value={s.label}
                  onChange={(e) =>
                    useStore.getState().update(
                      (p) => {
                        p.images3d![i].label = e.target.value;
                      },
                      { coalesce: `shot${i}` }
                    )
                  }
                />
                <button
                  className="ghost small"
                  onClick={() =>
                    useStore.getState().update((p) => {
                      p.images3d!.splice(i, 1);
                    })
                  }>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
