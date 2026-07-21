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
  // Always resolve to the bin folder in workspace
  return path.join(__dirname, 'bin', 'yt-dlp.exe');
}

// 5. Fetch link metadata (title, formats, thumbnail, duration, uploader)
ipcMain.handle('get-video-info', async (event, url) => {
  return new Promise((resolve) => {
    const ytdlp = getYtdlpPath();
    console.log(`Fetching info with yt-dlp: ${ytdlp} for URL: ${url}`);

    // Run yt-dlp --dump-json url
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
        // Process formats to extract unique resolutions
        const formats = [];
        if (metadata.formats) {
          metadata.formats.forEach(f => {
            // Include formats with resolution and sound or audio-only
            if (f.height || f.resolution) {
              const res = f.height ? `${f.height}p` : f.resolution;
              const hasAudio = f.acodec && f.acodec !== 'none';
              const hasVideo = f.vcodec && f.vcodec !== 'none';
              
              // We want to offer clean format choices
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
          duration: metadata.duration, // in seconds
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
});

// 6. Download video/audio
let activeDownloads = new Map();

ipcMain.handle('start-download', async (event, { url, downloadDir, formatType, formatId }) => {
  const downloadId = Date.now().toString();
  const ytdlp = getYtdlpPath();

  // Output file template
  const outputTemplate = path.join(downloadDir, '%(title)s.%(ext)s');

  const args = [
    url,
    '-o', outputTemplate,
    '--newline',
    '--no-playlist',
    '--progress'
  ];

  // Apply format options
  if (formatType === 'audio') {
    // For audio only, download bestaudio and extract if ffmpeg is available
    // But since we may not have ffmpeg installed globally, we can just download bestaudio
    // yt-dlp by default downloads the best audio file directly
    args.push('-f', 'bestaudio');
  } else {
    // For video, if specific format ID is selected, use it
    if (formatId) {
      // Typically we want bestvideo+bestaudio for high res, but if they selected a specific stream,
      // it might only contain video. yt-dlp will automatically download best audio and merge if possible.
      // If we don't have ffmpeg, merging fails. So we download the merged stream or selected format.
      // To be safe, we can use the selected format id, or if 'best' is selected:
      if (formatId === 'best') {
        args.push('-f', 'bestvideo+bestaudio/best');
      } else {
        // download selected video format + best audio, or fallback to the exact format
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
  // RegEx for parsing yt-dlp progress
  // Format: [download]  12.3% of 45.6MiB at 4.2MiB/s ETA 00:08
  const progressRegex = /\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+([^\s]+)\s+at\s+([^\s]+)\s+ETA\s+([^\s]+)/;
  // RegEx for final file path
  // Format: [download] Destination: C:\Users\...\filename.ext
  const destRegex = /\[download\]\s+Destination:\s+(.+)/;
  const alreadyDownloadedRegex = /\[download\]\s+(.+)\s+has\s+already\s+been\s+downloaded/;

  downloadProcess.stdout.on('data', (data) => {
    const lines = data.toString().split('\n');
    lines.forEach(line => {
      // Check Destination filepath
      const destMatch = line.match(destRegex);
      if (destMatch) {
        filepath = destMatch[1].trim();
      }

      // Check if file is already downloaded
      const existMatch = line.match(alreadyDownloadedRegex);
      if (existMatch) {
        filepath = existMatch[1].trim();
      }

      // Check progress
      const progressMatch = line.match(progressRegex);
      if (progressMatch) {
        const percentage = parseFloat(progressMatch[1]);
        const size = progressMatch[2];
        const speed = progressMatch[3];
        const eta = progressMatch[4];

        // Send progress report to front-end
        if (mainWindow) {
          mainWindow.webContents.send('download-progress', {
            downloadId,
            percentage,
            size,
            speed,
            eta
          });
        }
      }
    });
  });

  downloadProcess.stderr.on('data', (data) => {
    console.error(`Download stderr: ${data.toString()}`);
  });

  downloadProcess.on('close', (code) => {
    activeDownloads.delete(downloadId);
    if (code === 0) {
      // If we couldn't parse the filepath, let's check if we can scan the folder or guess the name.
      // But usually yt-dlp outputs "Destination: filename"
      if (mainWindow) {
        mainWindow.webContents.send('download-success', {
          downloadId,
          filepath: filepath || 'Unknown filepath',
          filename: filepath ? path.basename(filepath) : 'Downloaded File'
        });
      }
    } else {
      if (mainWindow) {
        mainWindow.webContents.send('download-error', {
          downloadId,
          error: `Download failed with exit code ${code}`
        });
      }
    }
  });

  return downloadId;
});

// 7. Cancel active download
ipcMain.handle('cancel-download', (event, downloadId) => {
  const process = activeDownloads.get(downloadId);
  if (process) {
    process.kill('SIGINT');
    activeDownloads.delete(downloadId);
    return true;
  }
  return false;
});

