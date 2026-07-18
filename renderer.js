// Mock Electron APIs for standard browser preview and visual QA
if (typeof window.api === 'undefined') {
  console.log("Running in standard web browser - exposing mock window.api");
  
  const listeners = {
    progress: [],
    success: [],
    error: []
  };

  window.api = {
    getDefaultDownloadDir: async () => "/users/preview/downloads",
    selectFolder: async () => "/users/preview/custom_folder",
    openFolder: async (dir) => { console.log("Open folder:", dir); return { success: true }; },
    openFile: async (file) => { console.log("Open file:", file); return { success: true }; },
    getVideoInfo: async (url) => {
      // Simulate network delay
      await new Promise(r => setTimeout(r, 1500));
      return {
        success: true,
        title: "Yoinks Kinetic Loom UI - Fluid 3D Motion Showcase",
        uploader: "Design Team",
        thumbnail: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=400&q=80",
        duration: 324,
        url: url,
        formats: [
          { format_id: "1", resolution: "1080p", ext: "mp4", hasVideo: true, note: "Best Visual Quality" },
          { format_id: "2", resolution: "720p", ext: "mp4", hasVideo: true, note: "Balanced Quality" },
          { format_id: "3", resolution: "480p", ext: "mp4", hasVideo: true }
        ]
      };
    },
    startDownload: async (options) => {
      const downloadId = Math.floor(Math.random() * 1000000);
      
      // Simulate download progress steps
      let pct = 0;
      const interval = setInterval(() => {
        pct += Math.random() * 8 + 2;
        if (pct >= 100) {
          pct = 100;
          clearInterval(interval);
          
          // Trigger success event
          listeners.success.forEach(cb => cb({
            downloadId,
            filepath: "/users/preview/downloads/visual_showcase.mp4",
            filename: "visual_showcase.mp4"
          }));
        } else {
          // Trigger progress event
          const speed = (Math.random() * 15 + 5).toFixed(1); // 5-20 MiB/s
          listeners.progress.forEach(cb => cb({
            downloadId,
            percentage: pct,
            speed: `${speed} MiB/s`,
            size: `${(pct * 1.5).toFixed(1)} MiB`,
            eta: `${Math.ceil((100 - pct) / 8)}s`
          }));
        }
      }, 350);

      return downloadId;
    },
    cancelDownload: async (downloadId) => {
      console.log("Download cancelled:", downloadId);
      return true;
    },
    onDownloadProgress: (callback) => {
      listeners.progress.push(callback);
    },
    onDownloadSuccess: (callback) => {
      listeners.success.push(callback);
    },
    onDownloadError: (callback) => {
      listeners.error.push(callback);
    }
  };
}

// Elements
const urlInput = document.getElementById('url-input');
const clearBtn = document.getElementById('clear-btn');
const analysisLoader = document.getElementById('analysis-loader');
const errorAlert = document.getElementById('error-alert');
const errorMessage = document.getElementById('error-message');

const previewSection = document.getElementById('preview-section');
const videoThumbnail = document.getElementById('video-thumbnail');
const videoDuration = document.getElementById('video-duration');
const videoTitle = document.getElementById('video-title');
const videoChannel = document.getElementById('video-channel');

const tabVideo = document.getElementById('tab-video');
const tabAudio = document.getElementById('tab-audio');
const resolutionSelectorContainer = document.getElementById('resolution-selector-container');
const resolutionSelect = document.getElementById('resolution-select');

const destinationPath = document.getElementById('destination-path');
const changeDestBtn = document.getElementById('change-dest-btn');
const yoinkBtn = document.getElementById('yoink-btn');

const downloadSection = document.getElementById('download-section');
const cancelBtn = document.getElementById('cancel-btn');
const progressFill = document.getElementById('progress-fill');
const progressPercentage = document.getElementById('progress-percentage');
const downloadSpeed = document.getElementById('download-speed');
const downloadSize = document.getElementById('download-size');
const downloadEta = document.getElementById('download-eta');

const historyList = document.getElementById('history-list');
const clearHistoryBtn = document.getElementById('clear-history-btn');

// State
let selectedDirectory = '';
let currentVideoInfo = null;
let currentFormatType = 'video'; // 'video' or 'audio'
let activeDownloadId = null;
let downloadsHistory = [];
let loom = null;

// Init UI
async function init() {
  // Instantiate visualizer
  loom = new LoomVisualizer('loom-canvas');
  if (loom) loom.setState('idle');

  // Get default download folder
  selectedDirectory = await window.api.getDefaultDownloadDir();
  destinationPath.textContent = selectedDirectory;
  destinationPath.title = selectedDirectory;

  // Load download history
  loadHistory();

  // Setup Event Listeners
  urlInput.addEventListener('input', handleUrlInput);
  clearBtn.addEventListener('click', clearInput);
  
  tabVideo.addEventListener('click', () => setFormatType('video'));
  tabAudio.addEventListener('click', () => setFormatType('audio'));
  
  changeDestBtn.addEventListener('click', selectCustomDirectory);
  yoinkBtn.addEventListener('click', startDownload);
  cancelBtn.addEventListener('click', cancelDownload);
  clearHistoryBtn.addEventListener('click', clearAllHistory);

  // Setup IPC Download listeners
  window.api.onDownloadProgress((data) => {
    if (data.downloadId === activeDownloadId) {
      updateDownloadProgress(data);
    }
  });

  window.api.onDownloadSuccess((data) => {
    if (data.downloadId === activeDownloadId) {
      handleDownloadSuccess(data);
    }
  });

  window.api.onDownloadError((data) => {
    if (data.downloadId === activeDownloadId) {
      handleDownloadError(data);
    }
  });
}

// Clear Input
function clearInput() {
  urlInput.value = '';
  clearBtn.classList.add('hidden');
  resetAnalysisState();
  urlInput.focus();
}

// Handle pasting URL
let typingTimer;
function handleUrlInput() {
  const url = urlInput.value.trim();
  
  if (url.length > 0) {
    clearBtn.classList.remove('hidden');
  } else {
    clearBtn.classList.add('hidden');
  }

  // Clear previous timer
  clearTimeout(typingTimer);
  
  if (!url) {
    resetAnalysisState();
    return;
  }

  // Simple URL validation prefix
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('www.')) {
    if (loom) loom.setState('typing');
    // Wait for user to stop typing (800ms) before analyzing
    typingTimer = setTimeout(() => {
      analyzeLink(url);
    }, 800);
  } else {
    resetAnalysisState();
  }
}

// Reset UI state before new analysis
function resetAnalysisState() {
  analysisLoader.classList.add('hidden');
  errorAlert.classList.add('hidden');
  previewSection.classList.add('hidden');
  yoinkBtn.classList.add('disabled');
  yoinkBtn.disabled = true;
  yoinkBtn.querySelector('.btn-text').textContent = 'Yoink Video';
  currentVideoInfo = null;
  if (loom) loom.setState('idle');
}

// Call main process to analyze URL
async function analyzeLink(url) {
  resetAnalysisState();
  analysisLoader.classList.remove('hidden');
  if (loom) loom.setState('analyzing');

  try {
    const result = await window.api.getVideoInfo(url);
    analysisLoader.classList.add('hidden');

    if (!result.success) {
      showError(result.error || 'Failed to inspect link. Ensure the link is correct and you have internet access.');
      if (loom) loom.setState('error');
      return;
    }

    // Success! Display preview
    currentVideoInfo = result;
    displayVideoPreview(result);
    if (loom) loom.setState('idle');
  } catch (err) {
    analysisLoader.classList.add('hidden');
    showError('An unexpected error occurred while analyzing: ' + err.message);
  }
}

// Show error message
function showError(msg) {
  errorAlert.classList.remove('hidden');
  // Trim extremely long yt-dlp error reports
  if (msg.length > 200) {
    errorMessage.textContent = msg.substring(0, 197) + '...';
  } else {
    errorMessage.textContent = msg;
  }
}

// Format duration
function formatSeconds(seconds) {
  if (!seconds) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds - (hrs * 3600)) / 60);
  const secs = Math.floor(seconds - (hrs * 3600) - (mins * 60));
  
  let result = '';
  if (hrs > 0) {
    result += hrs + ':' + (mins < 10 ? '0' : '');
  }
  result += mins + ':' + (secs < 10 ? '0' : '') + secs;
  return result;
}

// Display Video Preview
function displayVideoPreview(info) {
  videoTitle.textContent = info.title;
  videoTitle.title = info.title;
  videoChannel.textContent = info.uploader;
  videoThumbnail.src = info.thumbnail || 'placeholder.jpg';
  
  if (info.duration) {
    videoDuration.textContent = formatSeconds(info.duration);
    videoDuration.classList.remove('hidden');
  } else {
    videoDuration.classList.add('hidden');
  }

  // Populate formats dropdown
  populateResolutions(info.formats);

  // Enable download button
  yoinkBtn.classList.remove('disabled');
  yoinkBtn.disabled = false;
  setFormatType(currentFormatType); // refresh button text
  
  previewSection.classList.remove('hidden');
}

// Populate resolutions
function populateResolutions(formats) {
  resolutionSelect.innerHTML = '';
  
  // Default Best Quality Option
  const bestOption = document.createElement('option');
  bestOption.value = 'best';
  bestOption.textContent = 'Best Quality (Recommended)';
  resolutionSelect.appendChild(bestOption);

  if (!formats || formats.length === 0) {
    return;
  }

  // Deduplicate and filter resolutions
  const seenResolutions = new Set();
  const sortedFormats = formats
    .filter(f => f.hasVideo)
    .sort((a, b) => {
      // Sort by height numerical value if possible, else resolution string
      const getVal = (str) => parseInt(str) || 0;
      return getVal(b.resolution) - getVal(a.resolution);
    });

  sortedFormats.forEach(f => {
    const label = `${f.resolution} (${f.ext}) ${f.note ? `- ${f.note}` : ''}`;
    if (!seenResolutions.has(label)) {
      seenResolutions.add(label);
      const opt = document.createElement('option');
      opt.value = f.format_id;
      opt.textContent = label;
      resolutionSelect.appendChild(opt);
    }
  });
}

// Toggle format type tabs
function setFormatType(type) {
  currentFormatType = type;
  
  if (type === 'video') {
    tabVideo.classList.add('active');
    tabAudio.classList.remove('active');
    resolutionSelectorContainer.classList.remove('hidden');
    yoinkBtn.querySelector('.btn-text').textContent = 'Yoink Video';
  } else {
    tabVideo.classList.remove('active');
    tabAudio.classList.add('active');
    resolutionSelectorContainer.classList.add('hidden');
    yoinkBtn.querySelector('.btn-text').textContent = 'Yoink Audio';
  }
}

// Browse destination folder
async function selectCustomDirectory() {
  const dir = await window.api.selectFolder();
  if (dir) {
    selectedDirectory = dir;
    destinationPath.textContent = dir;
    destinationPath.title = dir;
  }
}

// Start Download execution
async function startDownload() {
  if (!currentVideoInfo) return;

  // Toggle download view
  downloadSection.classList.remove('hidden');
  resetProgressCard();
  yoinkBtn.classList.add('disabled');
  yoinkBtn.disabled = true;
  urlInput.disabled = true;
  changeDestBtn.disabled = true;
  if (loom) loom.setState('downloading');

  const formatId = resolutionSelect.value;

  try {
    activeDownloadId = await window.api.startDownload({
      url: currentVideoInfo.url,
      downloadDir: selectedDirectory,
      formatType: currentFormatType,
      formatId: currentFormatType === 'video' ? formatId : null
    });
  } catch (err) {
    handleDownloadError({ error: err.message });
  }
}

// Reset active progress UI values
function resetProgressCard() {
  progressFill.style.width = '0%';
  progressPercentage.textContent = '0.0%';
  downloadSpeed.textContent = '0.0 MiB/s';
  downloadSize.textContent = '0.0 MiB';
  downloadEta.textContent = '--:--';
  document.querySelector('.download-status-text').textContent = 'Downloading...';
  cancelBtn.classList.remove('hidden');
}

// Handle real-time stdout updates
function updateDownloadProgress(data) {
  progressFill.style.width = `${data.percentage}%`;
  progressPercentage.textContent = `${data.percentage.toFixed(1)}%`;
  downloadSpeed.textContent = data.speed;
  downloadSize.textContent = data.size;
  downloadEta.textContent = data.eta;

  // Parse download speed to pass to visualizer
  let speedMiB = 0;
  if (data.speed) {
    const match = data.speed.match(/([\d.]+)\s*(\w+)/);
    if (match) {
      const val = parseFloat(match[1]);
      const unit = match[2].toLowerCase();
      if (unit.startsWith('ki')) speedMiB = val / 1024;
      else if (unit.startsWith('mi')) speedMiB = val;
      else if (unit.startsWith('gi')) speedMiB = val * 1024;
      else speedMiB = val / (1024 * 1024);
    }
  }
  if (loom) loom.setDownloadMetrics(data.percentage, speedMiB);
}

// Download Success Handler
function handleDownloadSuccess(data) {
  // Update UI status
  document.querySelector('.download-status-text').textContent = 'Completed!';
  progressFill.style.width = '100%';
  progressPercentage.textContent = '100.0%';
  cancelBtn.classList.add('hidden');
  downloadSpeed.textContent = 'Done';
  downloadEta.textContent = '00:00';

  // Restore form accessibility
  urlInput.disabled = false;
  changeDestBtn.disabled = false;
  yoinkBtn.classList.remove('disabled');
  yoinkBtn.disabled = false;

  // Trigger Loom completion effect
  if (loom) loom.triggerSuccessFlash();

  // Add to local history
  const newItem = {
    id: data.downloadId,
    title: currentVideoInfo.title,
    filepath: data.filepath,
    filename: data.filename,
    type: currentFormatType,
    date: new Date().toLocaleDateString(),
    dir: selectedDirectory
  };

  downloadsHistory.unshift(newItem);
  saveHistory();
  renderHistory();
  activeDownloadId = null;

  // Clear inputs after short delay
  setTimeout(() => {
    downloadSection.classList.add('hidden');
    clearInput();
  }, 2500);
}

// Download Error Handler
function handleDownloadError(data) {
  document.querySelector('.download-status-text').textContent = 'Failed';
  cancelBtn.classList.add('hidden');
  
  urlInput.disabled = false;
  changeDestBtn.disabled = false;
  yoinkBtn.classList.remove('disabled');
  yoinkBtn.disabled = false;
  activeDownloadId = null;

  if (loom) loom.setState('error');

  showError(data.error || 'Download failed unexpectedly. Check your connection or format settings.');
  
  setTimeout(() => {
    downloadSection.classList.add('hidden');
    if (loom) loom.setState('idle');
  }, 4000);
}

// Cancel current spawn job
async function cancelDownload() {
  if (activeDownloadId) {
    const success = await window.api.cancelDownload(activeDownloadId);
    if (success) {
      document.querySelector('.download-status-text').textContent = 'Cancelled';
      cancelBtn.classList.add('hidden');
      urlInput.disabled = false;
      changeDestBtn.disabled = false;
      yoinkBtn.classList.remove('disabled');
      yoinkBtn.disabled = false;
      activeDownloadId = null;
      
      if (loom) loom.setState('idle');
      
      setTimeout(() => {
        downloadSection.classList.add('hidden');
      }, 1500);
    }
  }
}

// Load download items from LocalStorage
function loadHistory() {
  try {
    const data = localStorage.getItem('yoinks_history');
    downloadsHistory = data ? JSON.parse(data) : [];
  } catch (err) {
    downloadsHistory = [];
  }
  renderHistory();
}

// Save history array
function saveHistory() {
  localStorage.setItem('yoinks_history', JSON.stringify(downloadsHistory));
}

// Render history checklist
function renderHistory() {
  historyList.innerHTML = '';
  
  if (downloadsHistory.length === 0) {
    clearHistoryBtn.classList.add('hidden');
    const empty = document.createElement('div');
    empty.className = 'empty-history';
    empty.innerHTML = `
      <svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
      <p>Your download history will appear here.</p>
    `;
    historyList.appendChild(empty);
    return;
  }

  clearHistoryBtn.classList.remove('hidden');

  downloadsHistory.forEach(item => {
    const row = document.createElement('div');
    row.className = 'glass-card history-item';
    
    const details = document.createElement('div');
    details.className = 'history-item-details';
    
    const title = document.createElement('div');
    title.className = 'history-item-title';
    title.textContent = item.title;
    title.title = item.title;
    
    const meta = document.createElement('div');
    meta.className = 'history-item-meta';
    
    const badge = document.createElement('span');
    badge.className = `type-badge ${item.type}`;
    badge.textContent = item.type;
    
    const dateText = document.createElement('span');
    dateText.textContent = item.date;

    meta.appendChild(badge);
    meta.appendChild(dateText);
    details.appendChild(title);
    details.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'history-item-actions';

    // 1. Play / Open File button
    const openFileBtn = document.createElement('button');
    openFileBtn.className = 'action-btn';
    openFileBtn.title = 'Open File';
    openFileBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
    openFileBtn.addEventListener('click', () => {
      window.api.openFile(item.filepath);
    });

    // 2. Open containing folder button
    const openFolderBtn = document.createElement('button');
    openFolderBtn.className = 'action-btn';
    openFolderBtn.title = 'Open Folder';
    openFolderBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;
    openFolderBtn.addEventListener('click', () => {
      window.api.openFolder(item.dir);
    });

    // 3. Delete from history button
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'action-btn delete-btn';
    deleteBtn.title = 'Remove from History';
    deleteBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
    deleteBtn.addEventListener('click', () => {
      deleteHistoryItem(item.id);
    });

    actions.appendChild(openFileBtn);
    actions.appendChild(openFolderBtn);
    actions.appendChild(deleteBtn);

    row.appendChild(details);
    row.appendChild(actions);
    historyList.appendChild(row);
  });
}

// Delete item
function deleteHistoryItem(id) {
  downloadsHistory = downloadsHistory.filter(item => item.id !== id);
  saveHistory();
  renderHistory();
}

// Clear all history
function clearAllHistory() {
  if (confirm('Are you sure you want to clear your download history? (This will not delete the actual files from your disk)')) {
    downloadsHistory = [];
    saveHistory();
    renderHistory();
  }
}

// Start app
init();
