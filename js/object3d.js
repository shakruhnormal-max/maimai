/* ============================================================
   OBJECT3D.JS  —  создание псевдо-3D объектов через Three.js
   Режим A: прямоугольная экструдированная пластина
   Режим B: экструзия по альфа-маске (упрощённая — прямоугольник
            с текстурой, прозрачные пиксели скрыты через alphaTest)
   ============================================================ */
window.Object3D = (function () {

  const { state } = App;

  /* ---- загрузка текстуры из dataURL ---- */
  function loadTexture(dataURL) {
    return new Promise((resolve) => {
      const loader = new THREE.TextureLoader();
      loader.load(dataURL, (tex) => {
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = 4;
        resolve(tex);
      });
    });
  }

  /* ---- построить mesh для объекта ---- */
  async function buildMesh(obj) {
    // Если mesh уже существует — удалить
    if (obj._mesh && state.scene) {
      state.scene.remove(obj._mesh);
      obj._mesh = null;
    }

    const url = (obj.useBgRemove && obj.processedURL) ? obj.processedURL : obj.imageURL;
    if (!url) return null;

    const tex = await loadTexture(url);
    obj._texture = tex;

    const imgW = tex.image.width;
    const imgH = tex.image.height;
    const aspect = imgW / imgH;

    // нормализованные размеры (высота = 1 условная единица)
    const objH = 1;
    const objW = aspect;
    const depth = (obj.thickness / Math.max(imgW, imgH)) * objH * 5; // масштаб толщины

    const group = new THREE.Group();

    if (obj.mode === 'A') {
      // --- Режим A: BoxGeometry (экструдированная пластина) ---
      const geo = new THREE.BoxGeometry(objW, objH, depth);

      // Для лицевой и задней граней — текстура, для боковых — цвет из краевых пикселей
      const matFace = new THREE.MeshLambertMaterial({
        map: tex, transparent: true, alphaTest: 0.05,
        side: THREE.FrontSide,
      });
      const matBack = new THREE.MeshLambertMaterial({
        map: tex, transparent: true, alphaTest: 0.05,
        side: THREE.BackSide,
      });
      const matSide = new THREE.MeshLambertMaterial({
        color: _sampleEdgeColor(tex),
        transparent: true,
      });

      // BoxGeometry материалы: right,left,top,bottom,front,back
      const materials = [matSide, matSide, matSide, matSide, matFace, matBack];
      const mesh = new THREE.Mesh(geo, materials);
      group.add(mesh);

    } else {
      // --- Режим B: плоскость с alphaTest (форма по альфа-маске) ---
      // Лицевая
      const geoFront = new THREE.PlaneGeometry(objW, objH);
      const matFront = new THREE.MeshLambertMaterial({
        map: tex, transparent: true, alphaTest: 0.1,
        side: THREE.FrontSide,
      });
      const front = new THREE.Mesh(geoFront, matFront);
      front.position.z = depth / 2;
      group.add(front);

      // Задняя
      const geoBack = new THREE.PlaneGeometry(objW, objH);
      const matBackB = new THREE.MeshLambertMaterial({
        map: tex, transparent: true, alphaTest: 0.1,
        side: THREE.BackSide,
      });
      const back = new THREE.Mesh(geoBack, matBackB);
      back.position.z = -depth / 2;
      group.add(back);

      // Тонкие боковины через EdgesGeometry — создадим несколько тонких плоскостей
      _addAlphaSides(group, tex, objW, objH, depth);
    }

    // Применяем трансформации из объекта
    _applyTransform(group, obj);

    if (state.scene) state.scene.add(group);
    obj._mesh = group;
    return group;
  }

  /* ---- добавить боковые грани по упрощённому контуру (режим B) ---- */
  function _addAlphaSides(group, tex, w, h, depth) {
    // Для реалистичного вида добавим 4 стороны прямоугольника как тонкие пластины
    // В полной реализации здесь было бы трейсирование альфа-контура, но это требует
    // извлечения пикселей и построения mesh из контурных полигонов (сложно в браузере)
    const edgeColor = _sampleEdgeColor(tex);
    const mat = new THREE.MeshLambertMaterial({ color: edgeColor, transparent: true });

    const sides = [
      { pos: [0,  h/2, 0], rot: [Math.PI/2, 0, 0], s: [w, depth] },
      { pos: [0, -h/2, 0], rot: [Math.PI/2, 0, 0], s: [w, depth] },
      { pos: [ w/2, 0, 0], rot: [0, Math.PI/2, 0], s: [depth, h] },
      { pos: [-w/2, 0, 0], rot: [0, Math.PI/2, 0], s: [depth, h] },
    ];

    sides.forEach(({ pos, rot, s }) => {
      const g = new THREE.PlaneGeometry(s[0], s[1]);
      const m = new THREE.Mesh(g, mat);
      m.position.set(...pos);
      m.rotation.set(...rot);
      group.add(m);
    });
  }

  /* ---- взять средний цвет краёв текстуры ---- */
  function _sampleEdgeColor(tex) {
    try {
      const img = tex.image;
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      const ctx = c.getContext('2d');
      const sample = (x, y) => {
        const d = ctx.getImageData(x, y, 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      const points = [
        sample(0, 0), sample(img.width-1, 0),
        sample(0, img.height-1), sample(img.width-1, img.height-1),
        sample(Math.floor(img.width/2), 0),
      ];
      const avg = points.reduce((a, b) => [a[0]+b[0], a[1]+b[1], a[2]+b[2]], [0,0,0]);
      return new THREE.Color(avg[0]/points.length/255, avg[1]/points.length/255, avg[2]/points.length/255);
    } catch {
      return new THREE.Color(0x888888);
    }
  }

  /* ---- применить трансформации из объекта к mesh ---- */
  function _applyTransform(mesh, obj) {
    // конвертируем из пиксельных координат видео в нормализованные [-1..1]
    const { state: s } = App;
    const vw = s.videoWidth || 1280;
    const vh = s.videoHeight || 720;

    // позиция: 0,0 = центр экрана
    mesh.position.x = (obj.x / vw - 0.5) * 2 * (vw / vh);
    mesh.position.y = -(obj.y / vh - 0.5) * 2;
    mesh.position.z = 0;

    mesh.scale.setScalar(obj.scale);

    mesh.rotation.x = THREE.MathUtils.degToRad(obj.rotX);
    mesh.rotation.y = THREE.MathUtils.degToRad(obj.rotY);
    mesh.rotation.z = THREE.MathUtils.degToRad(obj.rotZ);
  }

  /* ---- обновить трансформации (без пересборки mesh) ---- */
  function updateTransform(obj) {
    if (!obj._mesh) return;
    _applyTransform(obj._mesh, obj);
  }

  /* ---- обновить прозрачность ---- */
  function updateOpacity(obj, opacity) {
    if (!obj._mesh) return;
    obj._mesh.traverse(child => {
      if (child.isMesh) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(m => { m.opacity = opacity; });
      }
    });
  }

  /* ---- обновить видимость ---- */
  function updateVisibility(obj) {
    if (!obj._mesh) return;
    obj._mesh.visible = obj.visible;
  }

  /* ---- анимация: вызывается из рендер-лупа ---- */
  function animateTick(obj, dt) {
    if (!obj._mesh) return;

    // прозрачность по времени
    const t = App.state.currentTime;
    let opacity = obj.opacity;

    if (t < obj.startTime || t > obj.endTime) {
      obj._mesh.visible = false;
      return;
    }
    obj._mesh.visible = obj.visible;

    // fade in
    if (obj.fadeInEnd > obj.fadeInStart && t >= obj.fadeInStart && t <= obj.fadeInEnd) {
      const p = (t - obj.fadeInStart) / (obj.fadeInEnd - obj.fadeInStart);
      opacity *= Math.min(1, p);
    } else if (t < obj.fadeInEnd) {
      opacity = 0;
    }

    // fade out
    if (obj.fadeOutEnd > obj.fadeOutStart && t >= obj.fadeOutStart && t <= obj.fadeOutEnd) {
      const p = (t - obj.fadeOutStart) / (obj.fadeOutEnd - obj.fadeOutStart);
      opacity *= Math.max(0, 1 - p);
    } else if (t > obj.fadeOutStart && obj.fadeOutEnd > obj.fadeOutStart) {
      opacity = 0;
    }

    updateOpacity(obj, Math.max(0, Math.min(1, opacity)));

    // автовращение
    if (obj.autoRotX) obj._mesh.rotation.x += THREE.MathUtils.degToRad(obj.rotSpeedX * obj.rotDirX * dt);
    if (obj.autoRotY) obj._mesh.rotation.y += THREE.MathUtils.degToRad(obj.rotSpeedY * obj.rotDirY * dt);
    if (obj.autoRotZ) obj._mesh.rotation.z += THREE.MathUtils.degToRad(obj.rotSpeedZ * obj.rotDirZ * dt);
  }

  /* ---- пересобрать mesh после изменения параметров ---- */
  async function rebuild(obj) {
    await buildMesh(obj);
  }

  return { buildMesh, updateTransform, updateOpacity, updateVisibility, animateTick, rebuild };
})();
