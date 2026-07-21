const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 720,
    minWidth: 800,
    minHeight: 650,
    show: false,
    frame: true, // Standard window controls, but we will style it beautifully
    backgroundColor: '#0b0d19',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile('index.html');

  // Open external links in user's browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC handlers

// 1. Get default download folder
ipcMain.handle('get-default-download-dir', () => {
  return path.join(os.homedir(), 'Downloads');
});

// 2. Select custom folder
ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select Destination Folder'
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

// 3. Open folder in Explorer
ipcMain.handle('open-folder', async (event, dirPath) => {
  try {
    if (fs.existsSync(dirPath)) {
      await shell.openPath(dirPath);
      return { success: true };
    }
    return { success: false, error: 'Directory does not exist' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// 4. Open downloaded file in system default app
ipcMain.handle('open-file', async (event, filePath) => {
  try {
    if (fs.existsSync(filePath)) {
      await shell.openPath(filePath);
      return { success: true };
    }
    return { success: false, error: 'File does not exist' };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Helper: Get yt-dlp path
function getYtdlpPath() {
  return path.join(__dirname, 'bin', 'yt-dlp.exe');
}

// In-memory mapping of active processes & HTTP state tracking
let activeDownloads = new Map();
let httpDownloadStates = new Map();

// Shared core: Fetch link metadata
async function getVideoInfoCore(url) {
  return new Promise((resolve) => {
    const ytdlp = getYtdlpPath();
    console.log(`Fetching info with yt-dlp: ${ytdlp} for URL: ${url}`);

    const process = spawn(ytdlp, ['--dump-json', '--no-warnings', '--flat-playlist', url]);

    let stdoutData = '';
    let stderrData = '';

    process.stdout.on('data', (data) => {
      stdoutData += data.toString();
    });

    process.stderr.on('data', (data) => {
      stderrData += data.toString();
    });

    process.on('close', (code) => {
      if (code !== 0) {
        console.error(`yt-dlp info failed with code ${code}. Error: ${stderrData}`);
        resolve({ success: false, error: stderrData || `Failed to fetch video info (Exit code ${code})` });
        return;
      }

      try {
        const metadata = JSON.parse(stdoutData);
        const formats = [];
        if (metadata.formats) {
          metadata.formats.forEach(f => {
            if (f.height || f.resolution) {
              const res = f.height ? `${f.height}p` : f.resolution;
              const hasAudio = f.acodec && f.acodec !== 'none';
              const hasVideo = f.vcodec && f.vcodec !== 'none';
              
              const formatObj = {
                format_id: f.format_id,
                ext: f.ext,
                resolution: res,
                fps: f.fps,
                note: f.format_note || '',
                hasAudio,
                hasVideo
              };
              formats.push(formatObj);
            }
          });
        }

        resolve({
          success: true,
          title: metadata.title,
          thumbnail: metadata.thumbnail || (metadata.thumbnails && metadata.thumbnails.length ? metadata.thumbnails[metadata.thumbnails.length - 1].url : ''),
          duration: metadata.duration,
          uploader: metadata.uploader || metadata.channel || 'Unknown Uploader',
          formats: formats,
          url: url
        });
      } catch (err) {
        console.error('Failed to parse metadata JSON', err);
        resolve({ success: false, error: 'Failed to parse metadata from link' });
      }
    });
  });
}

// Shared core: Start Download execution
function startDownloadCore({ url, downloadDir, formatType, formatId }, progressCb, successCb, errorCb) {
  const downloadId = Date.now().toString();
  const ytdlp = getYtdlpPath();

  const outputTemplate = path.join(downloadDir, '%(title)s.%(ext)s');

  const args = [
    url,
    '-o', outputTemplate,
    '--newline',
    '--no-playlist',
    '--progress'
  ];

  if (formatType === 'audio') {
    args.push('-f', 'bestaudio');
  } else {
    if (formatId) {
      if (formatId === 'best') {
        args.push('-f', 'bestvideo+bestaudio/best');
      } else {
        args.push('-f', `${formatId}+bestaudio/best`);
      }
    } else {
      args.push('-f', 'bestvideo+bestaudio/best');
    }
  }

  console.log(`Starting download: ${ytdlp} ${args.join(' ')}`);
  const downloadProcess = spawn(ytdlp, args);
  activeDownloads.set(downloadId, downloadProcess);

  let filepath = '';
  const progressRegex = /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+([^\s]+)\s+at\s+([^\s]+)\s+ETA\s+([^\s]+)/;
  const destRegex = /\[download\]\s+Destination:\s+(.+)/;
  const alreadyDownloadedRegex = /\[download\]\s+(.+)\s+has\s+already\s+been\s+downloaded/;

  downloadProcess.stdout.on('data', (data) => {
    const lines = data.toString().split('\n');
    lines.forEach(line => {
      const destMatch = line.match(destRegex);
      if (destMatch) {
        filepath = destMatch[1].trim();
      }

      const existMatch = line.match(alreadyDownloadedRegex);
      if (existMatch) {
        filepath = existMatch[1].trim();
      }

      const progressMatch = line.match(progressRegex);
      if (progressMatch) {
        const percentage = parseFloat(progressMatch[1]);
        const size = progressMatch[2];
        const speed = progressMatch[3];
        const eta = progressMatch[4];

        progressCb({
          downloadId,
          percentage,
          size,
          speed,
          eta
        });
      }
    });
  });

  downloadProcess.stderr.on('data', (data) => {
    console.error(`Download stderr: ${data.toString()}`);
  });

  downloadProcess.on('close', (code) => {
    activeDownloads.delete(downloadId);
    if (code === 0) {
      successCb({
        downloadId,
        filepath: filepath || 'Unknown filepath',
        filename: filepath ? path.basename(filepath) : 'Downloaded File'
      });
    } else {
      errorCb({
        downloadId,
        error: `Download failed with exit code ${code}`
      });
    }
  });

  return downloadId;
}

// Shared core: Cancel running download
function cancelDownloadCore(downloadId) {
  const process = activeDownloads.get(downloadId);
  if (process) {
    process.kill('SIGINT');
    activeDownloads.delete(downloadId);
    return true;
  }
  return false;
}

// --- Electron IPC Handlers mapping to Shared Cores ---

// 5. Fetch link metadata
ipcMain.handle('get-video-info', async (event, url) => {
  return await getVideoInfoCore(url);
});

// 6. Start download
ipcMain.handle('start-download', async (event, { url, downloadDir, formatType, formatId }) => {
  return startDownloadCore(
    { url, downloadDir, formatType, formatId },
    (progressData) => {
      if (mainWindow) {
        mainWindow.webContents.send('download-progress', progressData);
      }
    },
    (successData) => {
      if (mainWindow) {
        mainWindow.webContents.send('download-success', successData);
      }
    },
    (errorData) => {
      if (mainWindow) {
        mainWindow.webContents.send('download-error', errorData);
      }
    }
  );
});

// 7. Cancel download
ipcMain.handle('cancel-download', (event, downloadId) => {
  return cancelDownloadCore(downloadId);
});

// 8. Get mobile access URL
ipcMain.handle('get-mobile-access-url', () => {
  return MOBILE_ACCESS_URL;
});

// --- HTTP Web Server Setup for Android/iOS Network Clients ---
const http = require('http');
const crypto = require('crypto');
const url = require('url');

// Temporary folder configurations
const TEMP_DIR = path.join(__dirname, 'temp_downloads');
if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR);
}

// Clean up temp folder on startup to free space
function cleanupTempFolder() {
  try {
    if (fs.existsSync(TEMP_DIR)) {
      const files = fs.readdirSync(TEMP_DIR);
      for (const file of files) {
        fs.unlinkSync(path.join(TEMP_DIR, file));
      }
      console.log('Cleaned up previous temp downloads.');
    }
  } catch (err) {
    console.error('Failed to clean temp downloads folder:', err);
  }
}
cleanupTempFolder();

// Security token authentication parameters
const AUTH_TOKEN = crypto.randomBytes(8).toString('hex'); // 16-character secure random hex
let PORT = 3000;
let localIP = 'localhost';

function getLocalIPAddress() {
  const interfaces = os.networkInterfaces();
  for (const devName in interfaces) {
    const iface = interfaces[devName];
    for (let i = 0; i < iface.length; i++) {
      const alias = iface[i];
      if (alias.family === 'IPv4' && alias.address !== '127.0.0.1' && !alias.internal) {
        return alias.address;
      }
    }
  }
  return 'localhost';
}
localIP = getLocalIPAddress();
let MOBILE_ACCESS_URL = `http://${localIP}:${PORT}/?token=${AUTH_TOKEN}`;

// Simple cookie parser helper
function parseCookies(cookieHeader) {
  const list = {};
  if (!cookieHeader) return list;
  cookieHeader.split(';').forEach(cookie => {
    let parts = cookie.split('=');
    list[parts.shift().trim()] = decodeURI(parts.join('='));
  });
  return list;
}

const server = http.createServer((req, res) => {
  // Setup CORS Headers for local Wi-Fi cross-origin requests
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Cookie');
  res.setHeader('Access-Control-Allow-Credentials', 'true');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // 1. Authenticate Request using Token Query or Session Cookie
  const cookies = parseCookies(req.headers.cookie);
  const tokenQuery = parsedUrl.query.token;
  const isAuthorized = (tokenQuery === AUTH_TOKEN) || (cookies['yoinks_session'] === AUTH_TOKEN);

  if (!isAuthorized) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden - Access Token Required. Access via the link shown in the desktop app.');
    return;
  }

  // 2. Set Session Cookie on successful URL token entry
  if (tokenQuery === AUTH_TOKEN) {
    res.setHeader('Set-Cookie', `yoinks_session=${AUTH_TOKEN}; HttpOnly; SameSite=Strict; Path=/`);
  }

  // 3. Static Assets Server with Path Traversal Protection
  const staticFiles = {
    '/': { file: 'index.html', mime: 'text/html' },
    '/index.html': { file: 'index.html', mime: 'text/html' },
    '/styles.css': { file: 'styles.css', mime: 'text/css' },
    '/renderer.js': { file: 'renderer.js', mime: 'application/javascript' },
    '/loom-v2.js': { file: 'loom-v2.js', mime: 'application/javascript' }
  };

  if (staticFiles[pathname]) {
    const route = staticFiles[pathname];
    const filepath = path.normalize(path.join(__dirname, route.file));

    // Path Traversal Mitigation
    if (!filepath.startsWith(path.normalize(__dirname))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.readFile(filepath, (err, data) => {
      if (err) {
        res.writeHead(500);
        res.end('Internal Server Error');
      } else {
        res.writeHead(200, { 'Content-Type': route.mime });
        res.end(data);
      }
    });
    return;
  }

  // 4. API Endpoint Handlers
  if (pathname === '/api/info') {
    const videoUrl = parsedUrl.query.url;
    if (!videoUrl) {
      res.writeHead(400);
      res.end('Missing url parameter');
      return;
    }
    getVideoInfoCore(videoUrl).then(result => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    });
    return;
  }

  if (pathname === '/api/start-download') {
    const videoUrl = parsedUrl.query.url;
    const formatType = parsedUrl.query.formatType || 'video';
    const formatId = parsedUrl.query.formatId || null;

    if (!videoUrl) {
      res.writeHead(400);
      res.end('Missing url parameter');
      return;
    }

    const downloadId = Date.now().toString();
    httpDownloadStates.set(downloadId, {
      status: 'downloading',
      percentage: 0,
      size: '0.0 MiB',
      speed: '0.0 MiB/s',
      eta: '--:--'
    });

    startDownloadCore(
      { url: videoUrl, downloadDir: TEMP_DIR, formatType, formatId },
      (progressData) => {
        httpDownloadStates.set(downloadId, {
          status: 'downloading',
          percentage: progressData.percentage,
          size: progressData.size,
          speed: progressData.speed,
          eta: progressData.eta
        });
      },
      (successData) => {
        httpDownloadStates.set(downloadId, {
          status: 'success',
          percentage: 100,
          filepath: successData.filepath,
          filename: successData.filename
        });
      },
      (errorData) => {
        httpDownloadStates.set(downloadId, {
          status: 'error',
          error: errorData.error
        });
      }
    );

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, downloadId }));
    return;
  }

  if (pathname === '/api/download-progress') {
    const downloadId = parsedUrl.query.id;
    const state = httpDownloadStates.get(downloadId);
    if (!state) {
      res.writeHead(404);
      res.end('No active download state found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state));
    return;
  }

  if (pathname === '/api/cancel-download') {
    const downloadId = parsedUrl.query.id;
    const cancelled = cancelDownloadCore(downloadId);
    if (cancelled) {
      httpDownloadStates.delete(downloadId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    } else {
      res.writeHead(400);
      res.end('Download not found or cannot be cancelled');
    }
    return;
  }

  if (pathname === '/api/get-file') {
    const downloadId = parsedUrl.query.id;
    const state = httpDownloadStates.get(downloadId);
    if (!state || state.status !== 'success') {
      res.writeHead(404);
      res.end('File not found or not ready');
      return;
    }

    const filepath = state.filepath;
    if (!fs.existsSync(filepath)) {
      res.writeHead(404);
      res.end('File does not exist on host PC');
      return;
    }

    const filename = state.filename || path.basename(filepath);
    
    // Set headers to trigger native mobile/browser file saving
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
      'Content-Length': fs.statSync(filepath).size
    });

    const readStream = fs.createReadStream(filepath);
    readStream.pipe(res);

    // Clean up temp file on host PC immediately after successful transfer to client browser
    res.on('finish', () => {
      try {
        fs.unlinkSync(filepath);
        console.log(`Cleaned up temp download file: ${filepath}`);
        httpDownloadStates.delete(downloadId);
      } catch (e) {
        console.error(`Failed to clean up file ${filepath}:`, e);
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

// Port selection collision handler
function startHttpServer() {
  server.listen(PORT, '0.0.0.0', () => {
    MOBILE_ACCESS_URL = `http://${localIP}:${PORT}/?token=${AUTH_TOKEN}`;
    console.log(`Yoinks backend HTTP server running at: ${MOBILE_ACCESS_URL}`);
  });

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.log(`Port ${PORT} in use, retrying on port ${PORT + 1}...`);
      PORT++;
      MOBILE_ACCESS_URL = `http://${localIP}:${PORT}/?token=${AUTH_TOKEN}`;
      server.listen(PORT, '0.0.0.0');
    }
  });
}

// Hook HTTP server startup into Electron boot flow
startHttpServer();

