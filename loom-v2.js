class LoomVisualizer {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    if (!this.canvas) return;

    this.gl = null;
    this.isWebGL = false;
    
    // Space system components
    this.spaceSystem = document.getElementById('space-system');
    this.textEls = [];
    
    // Spring physics & state variables
    this.state = 'idle'; // idle, typing, analyzing, downloading, success, error
    this.time = 0;
    
    // Animation targets and currents (for smooth transitions)
    this.params = {
      speed: { current: 1.0, target: 1.0, stiffness: 0.08 },
      amplitude: { current: 0.06, target: 0.06, stiffness: 0.1 },
      frequency: { current: 3.5, target: 3.5, stiffness: 0.08 },
      zoom: { current: 1.0, target: 1.0, stiffness: 0.05 },
      chromaticAberration: { current: 0.002, target: 0.002, stiffness: 0.1 },
      wavePulse: { current: 0.0, target: 0.0, stiffness: 0.15 },
      flash: { current: 0.0, target: 0.0, stiffness: 0.2 },
      colorShift: { current: 0.0, target: 0.0, stiffness: 0.05 } // 0 = indigo/blue, 1 = magenta/cyan
    };

    this.downloadSpeed = 0;
    this.downloadProgress = 0;
    
    this.init();
  }

  init() {
    // Try to get WebGL context
    try {
      this.gl = this.canvas.getContext('webgl', { antialias: true, alpha: true }) || 
                this.canvas.getContext('experimental-webgl', { antialias: true, alpha: true });
      if (this.gl) {
        this.isWebGL = true;
      }
    } catch (e) {
      console.warn("WebGL context acquisition failed, falling back to 2D Canvas visualizer.");
    }

    // Handle resizing
    this.resize();
    window.addEventListener('resize', () => this.resize());

    if (this.isWebGL) {
      try {
        this.initWebGL();
      } catch (err) {
        console.error("WebGL initialization failed, falling back to 2D Canvas:", err);
        this.isWebGL = false;
        this.init2D();
      }
    } else {
      this.init2D();
    }

    this.initSpaceSystem();

    // Start animation loop
    this.tick = this.tick.bind(this);
    requestAnimationFrame(this.tick);
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;

    if (this.isWebGL && this.gl) {
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  // WebGL Shaders & Program setup
  initWebGL() {
    const gl = this.gl;

    // Vertex Shader: simple screen-covering quad
    const vsSource = `
      attribute vec2 a_position;
      varying vec2 v_uv;
      void main() {
        v_uv = a_position * 0.5 + 0.5;
        v_uv.y = 1.0 - v_uv.y;
        gl_Position = vec4(a_position, 0.0, 1.0);
      }
    `;

    // Fragment Shader: Renders intersecting diagonal glowing ribbons & star system in 3D perspective
    const fsSource = `
      precision highp float;
      varying vec2 v_uv;
      
      uniform float u_time;
      uniform vec2 u_resolution;
      uniform float u_speed;
      uniform float u_amplitude;
      uniform float u_frequency;
      uniform float u_zoom;
      uniform float u_chromaticAberration;
      uniform float u_wavePulse;
      uniform float u_flash;
      uniform float u_colorShift; // 0.0 = Indigo/Cyan, 1.0 = Magenta/Cyan

      // Helper function to draw a single wave ribbon line centered on a diagonal function
      float drawLine(vec2 uv, float offset, float freq, float amp, float speed, float thickness, float blur, float diagCenter) {
        float x = uv.x * freq - u_time * speed + offset;
        
        // Add multi-octave sine modulation (simulating 3D wave path)
        float wave = sin(x) * amp;
        wave += cos(x * 1.7 + u_time * 0.5) * amp * 0.4;
        wave += sin(x * 2.8 - u_time * 0.8) * amp * 0.15;
        
        // Wave pulse logic for downloading
        wave += sin(uv.x * 12.0 - u_time * 8.0) * u_wavePulse * 0.03;

        float dist = abs(uv.y - diagCenter - wave);
        return smoothstep(thickness + blur, thickness, dist);
      }

      void main() {
        vec2 uv = v_uv;
        
        // Perspective warp (simulate depth/3D perspective camera)
        float zoomFactor = u_zoom;
        vec2 centeredUv = uv - 0.5;
        centeredUv.x /= (1.0 - centeredUv.y * 0.35) * zoomFactor; // perspective pinch
        centeredUv.y /= zoomFactor;
        uv = centeredUv + 0.5;

        // Color definitions
        vec3 colorCyan = vec3(0.0, 0.95, 1.0);
        vec3 colorMagenta = vec3(1.0, 0.05, 0.55);
        vec3 colorIndigo = vec3(0.39, 0.4, 0.95);
        vec3 colorBlue = vec3(0.23, 0.51, 0.96);

        // Mix colors dynamically based on state shift
        vec3 baseColor1 = mix(colorIndigo, colorMagenta, u_colorShift);
        vec3 baseColor2 = mix(colorCyan, colorBlue, u_colorShift * 0.5);

        // We apply chromatic aberration by rendering offsets for R and B channels
        float ribbonR = 0.0;
        float ribbonG = 0.0;
        float ribbonB = 0.0;

        // Double-line diagonal cross ribbons
        float spacing = 0.12;

        for (int i = 0; i < 5; i++) {
          float idx = float(i);
          float offset = idx * spacing;
          float lineAmp = u_amplitude * (1.0 - abs(idx - 2.0) * 0.15);
          float lineSpeed = u_speed * (1.0 + idx * 0.05);

          // Diagonal center line targets
          float center1 = mix(0.18, 0.82, uv.x); // Top-left to bottom-right
          float center2 = mix(0.82, 0.18, uv.x); // Bottom-left to top-right

          // 1. Primary Diagonal Ribbon (Main)
          ribbonR += drawLine(uv - vec2(u_chromaticAberration, 0.0), offset, u_frequency, lineAmp, lineSpeed, 0.002, 0.012, center1);
          ribbonG += drawLine(uv, offset, u_frequency, lineAmp, lineSpeed, 0.002, 0.010, center1);
          ribbonB += drawLine(uv + vec2(u_chromaticAberration, 0.0), offset, u_frequency, lineAmp, lineSpeed, 0.002, 0.012, center1);

          float glow1 = drawLine(uv, offset, u_frequency, lineAmp, lineSpeed, 0.005, 0.08, center1);
          ribbonR += glow1 * 0.25;
          ribbonG += glow1 * 0.20;
          ribbonB += glow1 * 0.35;

          // 2. Secondary Crossing Ribbon (Fainter, opposite direction)
          float crossAmp = lineAmp * 0.45;
          float crossSpeed = lineSpeed * 0.8;
          float ribbon2R = drawLine(uv - vec2(u_chromaticAberration, 0.0), offset + 1.2, u_frequency * 0.8, crossAmp, crossSpeed, 0.001, 0.008, center2);
          float ribbon2G = drawLine(uv, offset + 1.2, u_frequency * 0.8, crossAmp, crossSpeed, 0.001, 0.006, center2);
          float ribbon2B = drawLine(uv + vec2(u_chromaticAberration, 0.0), offset + 1.2, u_frequency * 0.8, crossAmp, crossSpeed, 0.001, 0.008, center2);

          float glow2 = drawLine(uv, offset + 1.2, u_frequency * 0.8, crossAmp, crossSpeed, 0.003, 0.05, center2);
          ribbonR += ribbon2R * 0.3 + glow2 * 0.08;
          ribbonG += ribbon2G * 0.4 + glow2 * 0.06;
          ribbonB += ribbon2B * 0.5 + glow2 * 0.12;
        }

        // Combine into final glowing ribbon rgb
        vec3 ribbonColor = vec3(ribbonR, ribbonG, ribbonB);
        vec3 mainGrad = mix(baseColor1, baseColor2, uv.x);
        vec3 finalColor = ribbonColor * mainGrad;

        // Dynamic WebGL grid background
        float lineSize = 0.006;
        float valX = abs(fract(uv.x * 24.0 - u_time * u_speed * 0.05) - 0.5);
        float valY = abs(fract(uv.y * 12.0) - 0.5);
        float gridX = smoothstep(lineSize, 0.0, valX);
        float gridY = smoothstep(lineSize * 2.0, 0.0, valY);
        float gridLines = max(gridX, gridY);

        // Twinkling Space Star Particles
        float starDensity = 75.0;
        vec2 starUv = uv * starDensity;
        vec2 starGrid = floor(starUv);
        vec2 starFract = fract(starUv) - 0.5;
        float starSeed = sin(dot(starGrid, vec2(12.9898, 78.233))) * 43758.5453;
        float twinkle = sin(u_time * 2.0 + starSeed * 6.28) * 0.5 + 0.5;
        float isStar = step(0.988, fract(starSeed)); // ~1.2% cells have a star
        float starShape = smoothstep(0.08 * twinkle, 0.0, length(starFract));
        vec3 starsColor = vec3(isStar * starShape) * mix(vec3(0.85, 0.95, 1.0), vec3(1.0, 0.85, 0.95), fract(starSeed * 2.0));
        
        vec3 gridColor = mix(vec3(0.04, 0.05, 0.12), vec3(0.12, 0.08, 0.25), u_colorShift);
        
        // Mask grid & stars to fade out near edges
        float gridMask = smoothstep(0.0, 0.35, uv.y) * smoothstep(1.0, 0.65, uv.y);
        vec3 background = gridColor * (0.12 + 0.08 * sin(uv.x * 3.14)) + 
                          (gridLines * 0.025 * gridMask * mainGrad) + 
                          (starsColor * 0.45 * gridMask);

        // Compositing
        vec3 color = background + finalColor;

        // Apply completion flash
        color += vec3(u_flash * 0.8, u_flash * 0.9, u_flash * 1.0);

        gl_FragColor = vec4(color, 0.9);
      }
    `;

    this.program = this.createProgram(vsSource, fsSource);
    gl.useProgram(this.program);

    // Setup screen quad buffers
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    const positions = new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
      -1,  1,
       1, -1,
       1,  1,
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

    const positionLoc = gl.getAttribLocation(this.program, 'a_position');
    gl.enableVertexAttribArray(positionLoc);
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0);

    // Look up uniform locations
    this.uniforms = {
      time: gl.getUniformLocation(this.program, 'u_time'),
      resolution: gl.getUniformLocation(this.program, 'u_resolution'),
      speed: gl.getUniformLocation(this.program, 'u_speed'),
      amplitude: gl.getUniformLocation(this.program, 'u_amplitude'),
      frequency: gl.getUniformLocation(this.program, 'u_frequency'),
      zoom: gl.getUniformLocation(this.program, 'u_zoom'),
      chromaticAberration: gl.getUniformLocation(this.program, 'u_chromaticAberration'),
      wavePulse: gl.getUniformLocation(this.program, 'u_wavePulse'),
      flash: gl.getUniformLocation(this.program, 'u_flash'),
      colorShift: gl.getUniformLocation(this.program, 'u_colorShift')
    };
  }

  // 2D Canvas Fallback
  init2D() {
    this.ctx = this.canvas.getContext('2d');
  }

  createShader(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const infoLog = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error('WebGL shader compilation failed: ' + infoLog);
    }
    return shader;
  }

  createProgram(vsSource, fsSource) {
    const gl = this.gl;
    const vertexShader = this.createShader(gl.VERTEX_SHADER, vsSource);
    const fragmentShader = this.createShader(gl.FRAGMENT_SHADER, fsSource);

    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const infoLog = gl.getProgramInfoLog(program);
      gl.deleteShader(program, vertexShader);
      gl.deleteShader(program, fragmentShader);
      gl.deleteProgram(program);
      throw new Error('WebGL program linking failed: ' + infoLog);
    }
    return program;
  }

  // Update visual parameters based on current state using spring physics
  updateSprings() {
    const keys = Object.keys(this.params);
    for (let key of keys) {
      const p = this.params[key];
      p.current += (p.target - p.current) * p.stiffness;
    }
  }

  setState(state) {
    this.state = state;
    
    switch (state) {
      case 'idle':
        this.params.speed.target = 1.0;
        this.params.amplitude.target = 0.06;
        this.params.frequency.target = 3.2;
        this.params.zoom.target = 1.0;
        this.params.chromaticAberration.target = 0.002;
        this.params.colorShift.target = 0.0;
        this.params.wavePulse.target = 0.0;
        break;
      
      case 'typing':
        this.params.speed.target = 1.8;
        this.params.amplitude.target = 0.12;
        this.params.frequency.target = 5.0;
        this.params.zoom.target = 1.08;
        this.params.chromaticAberration.target = 0.005;
        this.params.colorShift.target = 0.3;
        this.params.wavePulse.target = 0.1;
        break;

      case 'analyzing':
        this.params.speed.target = 3.5;
        this.params.amplitude.target = 0.18;
        this.params.frequency.target = 7.5;
        this.params.zoom.target = 1.15;
        this.params.chromaticAberration.target = 0.012;
        this.params.colorShift.target = 0.6;
        this.params.wavePulse.target = 0.4;
        break;

      case 'downloading':
        this.params.zoom.target = 1.25;
        this.params.colorShift.target = 0.8;
        break;

      case 'success':
        this.params.flash.current = 1.0;
        this.params.flash.target = 0.0;
        this.params.speed.target = 4.0;
        this.params.amplitude.target = 0.25;
        this.params.chromaticAberration.target = 0.025;
        setTimeout(() => this.setState('idle'), 1200);
        break;

      case 'error':
        this.params.speed.target = 0.3;
        this.params.amplitude.target = 0.04;
        this.params.frequency.target = 10.0;
        this.params.zoom.target = 0.95;
        this.params.chromaticAberration.target = 0.015;
        this.params.colorShift.target = 1.0;
        break;
    }
  }

  setDownloadMetrics(progress, speedMiB) {
    if (this.state !== 'downloading') return;

    const speedFactor = Math.min(Math.max(speedMiB / 10.0, 0.5), 6.0);
    this.params.speed.target = 1.5 + speedFactor;
    this.params.frequency.target = 4.0 + speedFactor * 0.8;
    this.params.amplitude.target = 0.10 + Math.min(progress / 100.0, 1.0) * 0.08;
    this.params.chromaticAberration.target = 0.004 + (speedFactor * 0.002);
    this.params.wavePulse.target = 0.2 + (progress / 100.0) * 0.8;
  }

  triggerSuccessFlash() {
    this.setState('success');
  }

  // Visual render loop
  tick() {
    this.updateSprings();
    this.time += 0.01 * this.params.speed.current;

    if (this.isWebGL && this.gl) {
      this.drawWebGL();
    } else {
      this.draw2D();
    }

    // Animate swarming texts along infinity loops
    if (this.textEls && this.textEls.length > 0) {
      this.animateText();
    }

    requestAnimationFrame(this.tick);
  }
  // Dynamic Space System Initialization: populates multiple trailing elements
  initSpaceSystem() {
    if (!this.spaceSystem) return;
    this.spaceSystem.innerHTML = '';
    this.textEls = [];

    const count = 12; // 12 elements trailing in orbital loops
    for (let i = 0; i < count; i++) {
      // Create wrapper coordinate point
      const wrapper = document.createElement('div');
      wrapper.className = 'text-wrapper';

      // Create text element
      const el = document.createElement('div');
      el.className = 'space-text';
      
      // Alternate assignment: every 4th element is a live digital clock,
      // other ones are "Jecin Wise" (normal and deep glow shadows)
      if (i % 4 === 0) {
        el.classList.add('time-readout');
        el.textContent = '00:00:00';
      } else if (i % 2 === 0) {
        el.classList.add('shadow');
        el.textContent = 'Jecin Wise';
      } else {
        el.textContent = 'Jecin Wise';
      }
      
      wrapper.appendChild(el);
      this.spaceSystem.appendChild(wrapper);
      
      // Store the wrapper and the inner text child
      this.textEls.push({ wrapper, el });
    }
  }

  // Animates the swarming space elements along a 3D figure-8 Bernoulli Lemniscate
  animateText() {
    if (!this.textEls || this.textEls.length === 0) return;

    const w = window.innerWidth;
    const h = window.innerHeight;
    
    // Bounds of the figure-8 shape
    const rx = w * 0.24;
    const ry = h * 0.18;
    const count = this.textEls.length;

    // Get live time string for telemetry readouts
    const now = new Date();
    const hrs = String(now.getHours()).padStart(2, '0');
    const mins = String(now.getMinutes()).padStart(2, '0');
    const secs = String(now.getSeconds()).padStart(2, '0');
    const timeStr = `${hrs}:${mins}:${secs}`;

    for (let i = 0; i < count; i++) {
      const item = this.textEls[i];
      const wrapper = item.wrapper;
      const el = item.el;
      
      // Live-update clock elements
      if (el.classList.contains('time-readout')) {
        el.textContent = timeStr;
      }

      // Phase offset trails each element behind the previous one
      const t = this.time * 0.3 + (i * (Math.PI * 2.0) / count);

      // Bernoulli Lemniscate: x = cos(t)/(1+sin^2(t)), y = sin(t)cos(t)/(1+sin^2(t))
      const scale = 1.0 / (1.0 + Math.pow(Math.sin(t), 2));
      const x = rx * Math.cos(t) * scale;
      const y = ry * Math.sin(t) * Math.cos(t) * scale;
      const z = Math.sin(t * 2.0) * 80.0; // depth oscillation

      // Apply Y-axis and X-axis rotation matching phase
      const rotY = Math.cos(t) * 35;
      const rotX = Math.sin(t) * 20;

      // Translate the wrapper! No calc needed!
      wrapper.style.transform = `translate3d(${x}px, ${y}px, ${z}px) rotateY(${rotY}deg) rotateX(${rotX}deg)`;
    }
  }
  drawWebGL() {
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Pass uniforms to WebGL program
    gl.uniform1f(this.uniforms.time, this.time);
    gl.uniform2f(this.uniforms.resolution, this.width, this.height);
    gl.uniform1f(this.uniforms.speed, this.params.speed.current);
    gl.uniform1f(this.uniforms.amplitude, this.params.amplitude.current);
    gl.uniform1f(this.uniforms.frequency, this.params.frequency.current);
    gl.uniform1f(this.uniforms.zoom, this.params.zoom.current);
    gl.uniform1f(this.uniforms.chromaticAberration, this.params.chromaticAberration.current);
    gl.uniform1f(this.uniforms.wavePulse, this.params.wavePulse.current);
    gl.uniform1f(this.uniforms.flash, this.params.flash.current);
    gl.uniform1f(this.uniforms.colorShift, this.params.colorShift.current);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  draw2D() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.clearRect(0, 0, w, h);

    const colorShift = this.params.colorShift.current;
    const bgGrad = ctx.createRadialGradient(w/2, h/2, 10, w/2, h/2, w);
    const colVoid = `rgba(7, 9, 19, 0.95)`;
    const colGlow = colorShift > 0.5 ? `rgba(45, 12, 54, 0.9)` : `rgba(16, 20, 48, 0.9)`;
    bgGrad.addColorStop(0, colGlow);
    bgGrad.addColorStop(1, colVoid);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = colorShift > 0.5 ? `rgba(236, 72, 153, 0.03)` : `rgba(99, 102, 241, 0.03)`;
    ctx.lineWidth = 1;
    const gridSpacing = 40;
    for (let x = 0; x < w; x += gridSpacing) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y < h; y += gridSpacing) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const numWaves = 3;
    const amp = this.params.amplitude.current * h;
    const freq = this.params.frequency.current / w;
    const speed = this.params.speed.current;
    const flash = this.params.flash.current;
    
    const colCyan = "rgba(0, 242, 254, 0.85)";
    const colMagenta = "rgba(255, 5, 140, 0.85)";
    const colIndigo = "rgba(99, 102, 241, 0.85)";
    
    const waveColor = colorShift > 0.5 ? colMagenta : colCyan;

    ctx.shadowBlur = 20;
    ctx.shadowColor = waveColor;

    // Draw primary diagonal ribbon in 2D fallback
    for (let i = 0; i < numWaves; i++) {
      ctx.beginPath();
      ctx.lineWidth = 2 + (numWaves - i);
      ctx.strokeStyle = i === 1 ? colIndigo : waveColor;
      
      const waveOffset = i * 2.0;

      for (let x = 0; x <= w; x += 10) {
        const tX = x / w;
        const diagY = (0.2 + 0.6 * tX) * h; // Primary slope
        const rads = x * freq * 6.28 - this.time * 2.0 + waveOffset;
        let y = Math.sin(rads) * amp;
        y += Math.cos(rads * 1.5 + this.time) * amp * 0.3;
        y += Math.sin(rads * 2.4 - this.time * 1.5) * amp * 0.1;

        if (x === 0) {
          ctx.moveTo(x, diagY + y);
        } else {
          ctx.lineTo(x, diagY + y);
        }
      }
      ctx.stroke();
    }

    // Draw crossing diagonal ribbon in 2D fallback
    for (let i = 0; i < numWaves; i++) {
      ctx.beginPath();
      ctx.lineWidth = (2 + (numWaves - i)) * 0.5;
      ctx.strokeStyle = waveColor;
      
      const waveOffset = i * 2.0 + 1.2;

      for (let x = 0; x <= w; x += 10) {
        const tX = x / w;
        const diagY = (0.8 - 0.6 * tX) * h; // Secondary crossing slope
        const rads = x * freq * 5.0 - this.time * 1.5 + waveOffset;
        let y = Math.sin(rads) * amp * 0.4;
        y += Math.cos(rads * 1.3 + this.time * 0.8) * amp * 0.15;

        if (x === 0) {
          ctx.moveTo(x, diagY + y);
        } else {
          ctx.lineTo(x, diagY + y);
        }
      }
      ctx.stroke();
    }

    ctx.shadowBlur = 0;

    if (flash > 0) {
      ctx.fillStyle = `rgba(255, 255, 255, ${flash})`;
      ctx.fillRect(0, 0, w, h);
    }
  }
}
window.LoomVisualizer = LoomVisualizer;
