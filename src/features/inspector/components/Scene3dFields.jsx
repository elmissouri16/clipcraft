import React, { useEffect, useRef, useState } from 'react';
import { SCENE3D_MODE, normalizeScene3d } from '../../../../shared/scene3d.mjs';

function Numeric({ label, value, onChange, step = .1 }) {
  return <label className="graphic-field"><span>{label}</span>
    <input aria-label={label} type="number" step={step} value={value ?? ''} onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
  </label>;
}

function Vector({ label, value, onChange }) {
  return <fieldset className="graphic-group"><legend>{label}</legend>
    {['X', 'Y', 'Z'].map((axis, i) => <Numeric key={axis} label={label + ' ' + axis} value={value[i]}
      onChange={v => onChange(value.map((n, j) => j === i ? v : n))} />)}
  </fieldset>;
}

export default function Scene3dFields({ scene, onChange, onValidity, project, duration }) {
  const [selection, select] = useState(scene.objects[0]?.id || '');
  const [advanced, setAdvanced] = useState(false);
  const [importError, setImportError] = useState('');
  const [importing, setImporting] = useState(false);
  const mounted = useRef(false);
  const latest = useRef(scene);
  latest.current = scene;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const object = scene.objects.find(obj => obj.id === selection) || scene.objects[0];
  const model = project.media.find(item => item.type === 'model' && item.id === object?.model_id);
  const changeGroup = (key, fields) => onChange({ ...scene, [key]: { ...scene[key], ...fields } });
  const changeObject = (patch, current = scene, id = object?.id, model) => onChange({
    ...current,
    ...(patch.visible === false && current.camera.follow === id ? { camera: { ...current.camera, follow: null } } : {}),
    objects: current.objects.map(item => item.id === id ? { ...item, ...patch } : item),
  }, model);
  const importModel = async () => {
    setImporting(true);
    setImportError('');
    try {
      const model = await window.api.pickGraphicModel();
      if (!model || !mounted.current) return;
      if (model.error) throw Error(model.error);
      if (!latest.current.objects.some(obj => obj.id === object.id)) return;
      changeObject({ shape: 'model', model_id: model.id, animation: undefined }, latest.current, object.id, model);
    } catch (error) { if (mounted.current) setImportError(error.message); }
    finally { if (mounted.current) setImporting(false); }
  };
  return <div data-graphic-renderer={SCENE3D_MODE}>
    <fieldset className="graphic-group"><legend>3D Camera</legend>
      <Vector label="Camera position" value={scene.camera.position} onChange={position => changeGroup('camera', { position })} />
      <Vector label="Camera target" value={scene.camera.target} onChange={target => changeGroup('camera', { target })} />
      <Numeric label="Camera orbit (degrees)" value={scene.camera.orbit} onChange={orbit => changeGroup('camera', { orbit })} step={1} />
      <Numeric label="Field of view" value={scene.camera.fov} onChange={fov => changeGroup('camera', { fov })} step={1} />
      <label className="graphic-field"><span>Follow object</span>
        <select aria-label="Follow object" value={scene.camera.follow || ''} onChange={e => changeGroup('camera', { follow: e.target.value || null })}>
          <option value="">None</option>
          {scene.objects.filter(obj => obj.visible).map(obj => <option value={obj.id} key={obj.id}>{obj.id}</option>)}
        </select>
      </label>
      <CameraMotion camera={scene.camera} duration={duration} onChange={keyframes => changeGroup('camera', { keyframes })} />
    </fieldset>
    <fieldset className="graphic-group"><legend>Lighting and physics</legend>
      <Numeric label="Key light intensity" value={scene.light.intensity} onChange={intensity => changeGroup('light', { intensity })} />
      <Numeric label="Ambient light" value={scene.light.ambient} onChange={ambient => changeGroup('light', { ambient })} />
      <label className="graphic-field"><span>Lighting environment</span>
        <select aria-label="Lighting environment" value={scene.light.environment || 'none'} onChange={e => changeGroup('light', { environment: e.target.value })}>
          <option value="none">None</option><option value="studio">Studio</option><option value="outdoor">Outdoor</option>
        </select>
      </label>
      <label className="graphic-field"><span>Shadows</span>
        <input aria-label="Shadows" type="checkbox" checked={!!scene.light.shadows} onChange={e => changeGroup('light', { shadows: e.target.checked })} />
      </label>
      <Numeric label="Gravity Y" value={scene.gravity[1]} onChange={value => onChange({ ...scene, gravity: [scene.gravity[0], value, scene.gravity[2]] })} />
    </fieldset>
    {object && <fieldset className="graphic-group"><legend>Scene object</legend>
      <select aria-label="Scene object" value={object.id} onChange={e => select(e.target.value)}>
        {scene.objects.map(obj => <option value={obj.id} key={obj.id}>{obj.id}</option>)}
      </select>
      <label className="graphic-field"><span>Object color</span><input aria-label="Object color" type="color" value={object.color} onChange={e => changeObject({ color: e.target.value })} /></label>
      <label className="graphic-field"><span>Visible</span><input type="checkbox" checked={object.visible} onChange={e => changeObject({ visible: e.target.checked })} /></label>
      <Vector label="Object position" value={object.position} onChange={position => changeObject({ position })} />
      <Vector label="Object rotation (degrees)" value={object.rotation} onChange={rotation => changeObject({ rotation })} />
      {object.shape === 'sphere' || object.shape === 'cylinder'
        ? <Numeric label="Diameter" value={object.size[0]} onChange={value => changeObject({ size: [value, object.shape === 'sphere' ? value : object.size[1], value] })} />
        : <Vector label="Object size" value={object.size} onChange={size => changeObject({ size })} />}
      {object.shape === 'cylinder' && <Numeric label="Height" value={object.size[1]} onChange={value => changeObject({ size: [object.size[0], value, object.size[2]] })} />}
      <Numeric label="Bounce" value={object.bounce} onChange={bounce => changeObject({ bounce })} step={.05} />
      <Numeric label="Friction" value={object.friction} onChange={friction => changeObject({ friction })} step={.05} />
      {object.shape === 'car' && <DrivingFields object={object} duration={duration} onChange={changeObject} />}
      {object.shape !== 'car' && <div className="graphic-actions">
        {project.media.some(item => item.type === 'model') && <select aria-label="GLB model" value={object.model_id || ''}
          onChange={e => changeObject({ shape: 'model', model_id: e.target.value, animation: undefined })}>
          <option value="" disabled>Choose model</option>
          {project.media.filter(item => item.type === 'model').map(item => <option key={item.id} value={item.id} disabled={item.missing}>{item.name}</option>)}
        </select>}
        <button type="button" className="btn btn-sm" disabled={importing} onClick={importModel}>Import or relink GLB</button>
      </div>}
      {model && !model.missing && <ModelFields key={`${model.id}:${model.path}`} model={model} object={object}
        onChange={animation => changeObject({ animation })} />}
      {importError && <p className="graphic-error" role="alert">{importError}</p>}
    </fieldset>}
    <details open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
      <summary>Advanced scene JSON</summary>
      {advanced && <SceneJson scene={scene} onChange={onChange} onValidity={onValidity} />}
    </details>
  </div>;
}

function nextKey(keys, duration) {
  const last = keys.at(-1)?.at;
  if (last === undefined) return 0;
  const next = Math.min(Number(duration) || 0, Math.round((last + .5) * 1000) / 1000);
  return next > last ? next : null;
}

function CameraMotion({ camera, duration, onChange }) {
  const keys = camera.keyframes || [];
  const at = nextKey(keys, duration);
  return <details>
    <summary>Camera keyframes{keys.length ? ` (${keys.length})` : ''}</summary>
    {keys.map((key, index) => {
      const set = patch => onChange(keys.map((row, i) => i === index ? { ...row, ...patch } : row));
      return <fieldset className="graphic-group" key={index}><legend>Camera keyframe {index + 1}</legend>
        <Numeric label={`Camera keyframe ${index + 1} time`} value={key.at} onChange={at => set({ at })} />
        <Vector label={`Keyframe ${index + 1} position`} value={key.position || camera.position} onChange={position => set({ position })} />
        <Vector label={`Keyframe ${index + 1} target`} value={key.target || camera.target} onChange={target => set({ target })} />
        <Numeric label={`Keyframe ${index + 1} field of view`} value={key.fov ?? camera.fov} onChange={fov => set({ fov })} />
        <label className="graphic-field"><span>Easing</span>
          <select aria-label={`Keyframe ${index + 1} easing`} value={key.ease || 'smooth'} onChange={e => set({ ease: e.target.value })}>
            <option value="smooth">Smooth</option><option value="linear">Linear</option>
          </select>
        </label>
        <button className="btn btn-sm" type="button" onClick={() => onChange(keys.filter((_, i) => index !== i))}>Remove camera keyframe</button>
      </fieldset>;
    })}
    <button className="btn btn-sm" type="button" disabled={at === null || keys.length >= 128}
      onClick={() => onChange([...keys, { at, position: camera.position, target: camera.target, fov: camera.fov, ease: 'smooth' }])}>Add camera keyframe</button>
  </details>;
}

function DrivingFields({ object, duration, onChange }) {
  const controls = object.controls || [], at = nextKey(controls, duration);
  return <>
    <Numeric label="Front tire grip" value={object.vehicle?.frontGrip ?? 2}
      onChange={frontGrip => onChange({ vehicle: { ...object.vehicle, frontGrip } })} />
    <Numeric label="Rear tire grip" value={object.vehicle?.rearGrip ?? 2}
      onChange={rearGrip => onChange({ vehicle: { ...object.vehicle, rearGrip } })} />
    <details><summary>Driving cues{controls.length ? ` (${controls.length})` : ''}</summary>
      {controls.map((control, i) =>
        <fieldset className="graphic-group" key={i}><legend>Driving cue {i + 1}</legend>
          {['at', 'throttle', 'steer', 'brake', 'handbrake'].map(key => <Numeric key={key}
            label={`Driving cue ${i + 1} ${key}`} value={control[key] ?? 0}
            onChange={value => onChange({ controls: controls.map((row, index) => index === i ? { ...row, [key]: value } : row) })} />)}
          <button className="btn btn-sm" type="button" onClick={() => onChange({ controls: controls.filter((_, index) => index !== i) })}>Remove driving cue</button>
        </fieldset>)}
      <button className="btn btn-sm" type="button" disabled={at === null || controls.length >= 128}
        onClick={() => onChange({ controls: [...controls, { at, throttle: .45, steer: 0, brake: 0, handbrake: 0 }] })}>Add driving cue</button>
    </details>
  </>;
}

function ModelFields({ model, object, onChange }) {
  const [animations, setAnimations] = useState(model.animations);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    if (!model.animations && window.api.inspectGraphicModel) {
      window.api.inspectGraphicModel({ path: model.path }).then(result => {
        if (mounted.current && result.ok) setAnimations(result.animations);
      }).catch(() => {});
    }
    return () => { mounted.current = false; };
  }, [model.path]);
  const motion = object.animation || {};
  const index = typeof motion.clip === 'string' ? animations?.find(item => item.name === motion.clip)?.index : motion.clip;
  const chosen = animations?.find(item => item.index === (index ?? 0));
  const selected = motion.clip === null ? 'static' : chosen?.index?.toString() ?? 'default';
  const showPreview = async () => {
    setBusy(true); setError('');
    try {
      const result = await window.api.inspectGraphicModel({ path: model.path, rotation: object.rotation, preview: true });
      if (!mounted.current) return;
      if (!result.ok) throw Error(result.error);
      setAnimations(result.animations); setPreview(result.image);
    } catch (error) { if (mounted.current) setError(error.message); }
    finally { if (mounted.current) setBusy(false); }
  };
  return <fieldset className="graphic-group"><legend>{model.name}</legend>
    {model.credit?.providerName && <p className="lib-note">{[model.credit.providerName, model.credit.creator, model.credit.licenseName].filter(Boolean).join(' · ')}</p>}
    <button className="btn btn-sm" type="button" onClick={showPreview} disabled={busy || !window.api.inspectGraphicModel}>Preview model</button>
    {preview && <img src={preview} alt={`3D model preview of ${model.name}`} style={{ width: '100%', maxWidth: 320 }} />}
    {error && <p className="graphic-error" role="alert">{error}</p>}
    {!!animations?.length && <>
      <label className="graphic-field"><span>Model animation</span>
        <select aria-label="Model animation" value={selected}
          onChange={e => onChange({ clip: e.target.value === 'static' ? null : Number(e.target.value) })}>
          <option value="static">Static pose</option>
          {selected === 'default' && <option value="default" disabled>Choose an animation</option>}
          {animations.map(clip => <option value={clip.index} key={clip.index}>{clip.name}</option>)}
        </select>
      </label>
      {motion.clip !== null && <>
        <Numeric label="Animation start (s)" value={motion.start ?? 0} onChange={start => onChange({ ...motion, start })} />
        <Numeric label="Animation end (s)" value={motion.end ?? chosen?.duration}
          onChange={end => onChange({ ...motion, end: end === '' ? undefined : end })} />
        <Numeric label="Animation speed" value={motion.speed ?? 1} onChange={speed => onChange({ ...motion, speed })} />
        <label className="graphic-field"><span>Loop animation</span>
          <input aria-label="Loop animation" type="checkbox" checked={motion.loop !== false} onChange={e => onChange({ ...motion, loop: e.target.checked })} />
        </label>
      </>}
    </>}
  </fieldset>;
}

function SceneJson({ scene, onChange, onValidity }) {
  const [text, setText] = useState(() => JSON.stringify(scene, null, 2));
  const [valid, setValid] = useState(true);
  const last = useRef(scene);
  useEffect(() => {
    if (scene === last.current) return;
    last.current = scene;
    setText(JSON.stringify(scene, null, 2));
    setValid(true);
    onValidity(true);
  }, [scene]);
  useEffect(() => () => onValidity(true), []);
  return <textarea aria-label="3D scene JSON" aria-invalid={!valid} rows={9} value={text} onChange={event => {
    const value = event.target.value;
    setText(value);
    try {
      last.current = normalizeScene3d(JSON.parse(value));
      onChange(last.current);
      onValidity(true);
      setValid(true);
    } catch { onValidity(false); setValid(false); }
  }} />;
}
