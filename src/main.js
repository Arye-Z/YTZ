// Firebase Analytics
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
import { getFirestore, collection, addDoc, serverTimestamp, doc, getDoc } from "firebase/firestore";
import { getStorage, ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { App } from '@capacitor/app';

const firebaseConfig = {
  apiKey: "AIzaSyDVQgmC6Eqf548y69qbjDB5M_TwAsJVcE4",
  authDomain: "ytz-kids-tv-2026.firebaseapp.com",
  projectId: "ytz-kids-tv-2026",
  storageBucket: "ytz-kids-tv-2026.firebasestorage.app",
  messagingSenderId: "739330478943",
  appId: "1:739330478943:web:406756e74e21624c7d9cea",
  measurementId: "G-PJ03MYQK91"
};

const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
export const db = getFirestore(app);
export const storage = getStorage(app);

// Helper to extract YouTube Video ID from a URL
function extractVideoID(url) {
  const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*).*/;
  const match = url.match(regExp);
  return (match && match[2].length === 11) ? match[2] : null;
}

document.addEventListener('DOMContentLoaded', async () => {
  const mainContent = document.getElementById('mainContent');
  const categoriesView = document.getElementById('categoriesView');
  const videosView = document.getElementById('videosView');
  const categoryVideoGrid = document.getElementById('categoryVideoGrid');
  const currentCategoryTitle = document.getElementById('currentCategoryTitle');
  const backBtn = document.getElementById('backBtn');

  const modal = document.getElementById('playerModal');
  const overlay = document.getElementById('playerOverlay');
  const closeBtn = document.getElementById('closeBtn');
  const iframeContainer = document.getElementById('iframeContainer');

  // Search Elements
  const searchInput = document.getElementById('searchInput');
  const searchView = document.getElementById('searchView');
  const searchVideoGrid = document.getElementById('searchVideoGrid');
  const closeSearchBtn = document.getElementById('closeSearchBtn');

  let allVideos = []; // Global list for search

  try {
    // Firestore is the source of truth. links.txt is retained only as a fallback.
    let topics;
    try {
      const configSnapshot = await getDoc(doc(db, 'ytzConfig', 'linksJson'));
      if (!configSnapshot.exists()) throw new Error('Firestore document not found');
      const config = configSnapshot.data();
      topics = config.topics || config.linksJson?.topics;
      if (!topics || typeof topics !== 'object') throw new Error('Firestore topics not found');
    } catch (e) {
      console.warn('Falling back to links.txt:', e);
      const response = await fetch('/links.txt', { cache: 'no-store' });
      if (!response.ok) throw new Error(`שגיאה בקריאת הקובץ (${response.status})`);

      const lines = (await response.text()).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      topics = {};
      let currentCategory = 'סרטונים כלליים';
      lines.forEach(line => {
        const videoId = extractVideoID(line);
        if (!videoId) {
          const cleanName = line.replace(/^[#\-\*\[\]]+\s*/, '').replace(/[\]]+$/, '').trim();
          if (cleanName) currentCategory = cleanName;
        } else {
          if (!topics[currentCategory]) topics[currentCategory] = [];
          topics[currentCategory].push(line);
        }
      });
    }

    // Fetch video titles metadata (pre-built on deploy)
    let videosMetadata = {};
    try {
      const metaRes = await fetch('https://ytz-kids-tv-2026.web.app/videos_metadata.json', { cache: 'no-store' });
      if (metaRes.ok) {
        videosMetadata = await metaRes.json();
      } else {
        throw new Error('Fallback');
      }
    } catch(e) {
      // Fallback to local
      try {
        const metaResLocal = await fetch('/videos_metadata.json');
        if (metaResLocal.ok) videosMetadata = await metaResLocal.json();
      } catch (eLocal) {}
    }

    // Clear loading state
    categoriesView.innerHTML = '';

    if (Object.keys(topics).length === 0) {
      categoriesView.innerHTML = '<div class="loading">לא נמצאו סרטונים.</div>';
      return;
    }

    // Convert Firestore topics to the existing UI model and deduplicate by ID.
    const categoriesMap = new Map();
    Object.entries(topics).forEach(([categoryName, links]) => {
      const uniqueIds = [];
      const seenIds = new Set();
      (Array.isArray(links) ? links : []).forEach(link => {
        const videoUrl = typeof link === 'string' ? link : link?.url;
        const videoId = link?.videoId || (typeof videoUrl === 'string' ? extractVideoID(videoUrl) : null);
        if (videoId && !seenIds.has(videoId)) {
          seenIds.add(videoId);
          uniqueIds.push(videoId);
          allVideos.push({ id: videoId, title: videosMetadata[videoId] || 'סרטון', category: categoryName });
        }
      });
      if (uniqueIds.length > 0) categoriesMap.set(categoryName, uniqueIds);
    });

    if (categoriesMap.size === 0) {
      categoriesView.innerHTML = '<div class="loading">לא נמצאו קישורים תקינים ליוטיוב.</div>';
      return;
    }

    // 4. Render category cards
    const categoriesGrid = document.createElement('div');
    categoriesGrid.className = 'categories-grid';
    categoriesView.appendChild(categoriesGrid);

    Array.from(categoriesMap.entries()).forEach(([categoryName, videoIds]) => {
      const card = document.createElement('div');
      card.className = 'category-card';

      const firstVideoId = videoIds[0];
      const thumbnailURL = `https://img.youtube.com/vi/${firstVideoId}/hqdefault.jpg`;

      card.innerHTML = `
        <div class="category-bg" style="background-image: url('${thumbnailURL}')"></div>
        <div class="category-overlay-bg"></div>
        <div class="category-content">
          <h3 class="category-card-title">${categoryName}</h3>
          <span class="category-count">${videoIds.length} סרטונים</span>
        </div>
      `;

      card.addEventListener('click', () => {
        history.pushState({ view: 'category' }, '');
        openCategory(categoryName, videoIds);
      });

      categoriesGrid.appendChild(card);
    });

    // Handle back button
    backBtn.addEventListener('click', () => {
      history.back();
    });

    // Function to render videos for a specific category
    async function openCategory(categoryName, videoIds) {
      categoriesView.classList.add('hidden');
      videosView.classList.remove('hidden');
      currentCategoryTitle.textContent = categoryName;

      categoryVideoGrid.innerHTML = '<div class="loading"><div class="spinner">🌟</div><span>טוען סרטונים...</span></div>';

      const videoPromises = videoIds.map(async (videoId) => {
        const thumbnailURL = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
        
        // Look up title from our pre-fetched metadata or allVideos
        let title = "סרטון";
        const globalVideo = allVideos.find(v => v.id === videoId);
        if (globalVideo && globalVideo.title !== "סרטון") {
          title = globalVideo.title;
        } else if (videosMetadata[videoId]) {
          title = videosMetadata[videoId];
          if (globalVideo) globalVideo.title = title;
        } else {
          try {
            const oembedRes = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${videoId}`);
            if (oembedRes.ok) {
              const data = await oembedRes.json();
              if (data.title) {
                title = data.title;
                if (globalVideo) globalVideo.title = title;
              }
            }
          } catch (err) {
            console.warn("Could not fetch title for video:", videoId);
          }
        }

        const card = createVideoCard(videoId, title, thumbnailURL);
        return card;
      });

      const cards = await Promise.all(videoPromises);
      categoryVideoGrid.innerHTML = ''; // clear loading
      cards.forEach(card => {
        if (card) categoryVideoGrid.appendChild(card);
      });
    }

    // Helper to create video cards (used by category and search views)
    function createVideoCard(videoId, title, thumbnailURL) {
      const card = document.createElement('div');
      card.className = 'video-card';
      card.innerHTML = `
        <div class="thumbnail-wrapper">
          <img src="${thumbnailURL}" alt="Video Thumbnail" class="thumbnail" loading="lazy" />
          <div class="play-icon">▶</div>
        </div>
        <div class="video-info">
          <h3 class="video-title" dir="auto">${title}</h3>
        </div>
      `;

      card.addEventListener('click', () => {
        history.pushState({ view: 'player' }, '');
        openPlayer(videoId);
      });

      return card;
    }

    // --- Search Logic ---
    let searchTimeout = null;

    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimeout);
      const query = searchInput.value.trim().toLowerCase();
      
      if (query.length < 2) {
        if (query.length === 0) closeSearch();
        return;
      }

      searchTimeout = setTimeout(() => {
        performSearch(query);
      }, 300);
    });

    function performSearch(query, isFirstTrigger = true) {
      if (!query) return;
      
      const results = allVideos.filter(video => 
        (video.title && video.title.toLowerCase().includes(query)) || 
        (video.category && video.category.toLowerCase().includes(query))
      );

      // Hide other views
      categoriesView.classList.add('hidden');
      videosView.classList.add('hidden');
      searchView.classList.remove('hidden');

      // Only clear if it's the first time or we have results (to avoid flickering)
      if (isFirstTrigger || results.length > 0) {
        searchVideoGrid.innerHTML = '';
      }

      if (results.length === 0) {
        searchVideoGrid.innerHTML = `<div class="loading">לא נמצאו סרטונים עבור <span dir="ltr">"${query}"</span></div>`;
        return;
      }

      // If we are refreshing, we only add new ones or replace
      results.forEach(video => {
        // Check if card already exists to avoid duplication
        if (document.getElementById(`search-card-${video.id}`)) return;

        const thumbnailURL = `https://img.youtube.com/vi/${video.id}/hqdefault.jpg`;
        const card = createVideoCard(video.id, video.title, thumbnailURL);
        card.id = `search-card-${video.id}`;
        searchVideoGrid.appendChild(card);
      });
    }

    function closeSearch() {
      searchView.classList.add('hidden');
      searchInput.value = '';
      if (!videosView.classList.contains('hidden')) {
        // Stay in category view
      } else {
        categoriesView.classList.remove('hidden');
      }
    }

    closeSearchBtn.addEventListener('click', () => {
      closeSearch();
    });

  } catch (error) {
    console.error('Error fetching links:', error);
    mainContent.innerHTML = `<div class="loading" style="padding: 2rem; color: #fff;">אופס! נראה שיש שגיאה בטעינת הקובץ.<br><span style="font-size:1rem">${error.message}</span></div>`;
  }

  // Handle Browser Back Button
  window.addEventListener('popstate', (event) => {
    if (modal.classList.contains('active')) {
      closePlayer(false); // Close player but don't call history.back()
    } else if (!searchView.classList.contains('hidden')) {
      closeSearch();
    } else if (!videosView.classList.contains('hidden')) {
      videosView.classList.add('hidden');
      categoriesView.classList.remove('hidden');
    }
  });

  // Handle Android Physical Back Button
  App.addListener('backButton', () => {
    if (modal.classList.contains('active')) {
      history.back();
    } else if (!videosView.classList.contains('hidden')) {
      history.back();
    } else {
      App.exitApp();
    }
  });

  // Load YouTube Iframe API
  if (!document.getElementById('yt-api-script')) {
    const tag = document.createElement('script');
    tag.id = 'yt-api-script';
    tag.src = "https://www.youtube.com/iframe_api";
    const firstScriptTag = document.getElementsByTagName('script')[0];
    if (firstScriptTag) {
      firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
    } else {
      document.head.appendChild(tag);
    }
  }

  // --- Player Logic ---
  let ytPlayer = null;
  let progressInterval = null;
  const playPauseBtn = document.getElementById('ctrlPlayPause');
  const progressBar = document.getElementById('progressBar');
  const progressWrap = document.getElementById('progressWrap');
  const timeDisplay = document.getElementById('timeDisplay');
  const volSlider = document.getElementById('volSlider');

  function formatTime(seconds) {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  function startProgressUpdater() {
    stopProgressUpdater();
    progressInterval = setInterval(() => {
      if (!ytPlayer || !ytPlayer.getCurrentTime || !ytPlayer.getDuration) return;
      const current = ytPlayer.getCurrentTime();
      const duration = ytPlayer.getDuration();
      if (duration > 0) {
        progressBar.style.width = ((current / duration) * 100) + '%';
        timeDisplay.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
      }
      // Update play/pause icon
      if (ytPlayer.getPlayerState) {
        const state = ytPlayer.getPlayerState();
        playPauseBtn.textContent = (state === 1) ? '⏸' : '▶';
      }
    }, 500);
  }

  function stopProgressUpdater() {
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = null;
    }
  }

  function openPlayer(videoId) {
    iframeContainer.innerHTML = `
      <div id="videoOverlay" style="position:absolute;top:0;left:0;width:100%;height:100%;z-index:20;background:rgba(0,0,0,0.01);cursor:pointer;" title="לחץ פעמיים למסך מלא, לחיצה אחת לעצירה\הפעלה">
        <div id="pauseIndicator" class="pause-indicator">⏸</div>
      </div>
      <iframe 
        id="ytIframe"
        src="https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&controls=0&playsinline=1&enablejsapi=1&origin=https%3A%2F%2Fytz-kids-tv-2026.web.app&widget_referrer=https%3A%2F%2Fytz-kids-tv-2026.web.app&fs=0&iv_load_policy=3" 
        title="YouTube video player" 
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share">
      </iframe>
    `;
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    progressBar.style.width = '0%';
    timeDisplay.textContent = '0:00 / 0:00';
    playPauseBtn.textContent = '⏸';

    const vOverlay = document.getElementById('videoOverlay');
    vOverlay.addEventListener('click', (e) => {
      // Small timeout to prevent single click collision with double click
      if (vOverlay.clickTimeout) clearTimeout(vOverlay.clickTimeout);
      vOverlay.clickTimeout = setTimeout(() => {
        playPauseBtn.click();
      }, 250);
    });

    vOverlay.addEventListener('dblclick', (e) => {
      clearTimeout(vOverlay.clickTimeout);
      document.getElementById('ctrlFullscreen').click();
    });

    function tryAttachPlayer() {
      if (window.YT && window.YT.Player) {
        ytPlayer = new window.YT.Player('ytIframe', {
          events: {
            'onReady': function () {
              if (ytPlayer.setVolume) {
                ytPlayer.setVolume(parseInt(volSlider.value));
              }
              startProgressUpdater();
            },
            'onStateChange': function (event) {
              const pauseIndicator = document.getElementById('pauseIndicator');
              if (event.data === window.YT.PlayerState.PAUSED) {
                if (pauseIndicator) pauseIndicator.classList.add('visible');
              } else if (event.data === window.YT.PlayerState.PLAYING) {
                if (pauseIndicator) pauseIndicator.classList.remove('visible');
              } else if (event.data === window.YT.PlayerState.ENDED) {
                closePlayer();
              }
            }
          }
        });
      } else {
        setTimeout(tryAttachPlayer, 100);
      }
    }

    tryAttachPlayer();
    // Reset speed UI
    currentSpeedIndex = 0;
    ctrlSpeed.textContent = '1x';
    updateMuteIcon(false);
  }

  function closePlayer(triggerHistoryBack = true) {
    stopProgressUpdater();
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
    if (ytPlayer && ytPlayer.destroy) {
      try {
        ytPlayer.destroy();
      } catch (e) {
        console.warn("Error destroying player:", e);
      }
    }
    ytPlayer = null;

    if (document.fullscreenElement || document.webkitFullscreenElement) {
      if (document.exitFullscreen) document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }
    document.querySelector('.player-content').classList.remove('fullscreen');

    if (triggerHistoryBack && history.state?.view === 'player') {
      // If we closed the player manually (X button) and the current state is player
      // we need to go back in history.
    }

    setTimeout(() => {
      iframeContainer.innerHTML = '';
    }, 400);
  }

  closeBtn.addEventListener('click', () => {
    history.back();
  });
  overlay.addEventListener('click', () => {
    history.back();
  });

  // --- Custom Control Bar ---
  document.getElementById('ctrlRewind').addEventListener('click', () => {
    if (ytPlayer && ytPlayer.getCurrentTime) {
      ytPlayer.seekTo(Math.max(0, ytPlayer.getCurrentTime() - 10), true);
    }
  });

  document.getElementById('ctrlForward').addEventListener('click', () => {
    if (ytPlayer && ytPlayer.getCurrentTime) {
      ytPlayer.seekTo(ytPlayer.getCurrentTime() + 10, true);
    }
  });

  playPauseBtn.addEventListener('click', () => {
    if (ytPlayer && ytPlayer.getPlayerState) {
      const state = ytPlayer.getPlayerState();
      if (state === 1) { // PLAYING
        ytPlayer.pauseVideo();
        playPauseBtn.textContent = '▶';
      } else {
        ytPlayer.playVideo();
        playPauseBtn.textContent = '⏸';
      }
    }
  });

  // Click on progress bar to seek
  progressWrap.addEventListener('click', (e) => {
    if (ytPlayer && ytPlayer.getDuration) {
      const rect = progressWrap.getBoundingClientRect();
      const pct = (e.clientX - rect.left) / rect.width;
      ytPlayer.seekTo(pct * ytPlayer.getDuration(), true);
    }
  });

  // Volume slider
  function updateVolSlider() {
    const val = volSlider.value;
    volSlider.style.background = `linear-gradient(to right, var(--primary-color) ${val}%, rgba(255, 255, 255, 0.3) ${val}%)`;
  }

  volSlider.addEventListener('input', () => {
    updateVolSlider();
    const val = parseInt(volSlider.value);
    if (ytPlayer && ytPlayer.setVolume) {
      ytPlayer.setVolume(val);
    }
    if (val === 0) {
      updateMuteIcon(true);
    } else {
      updateMuteIcon(false);
    }
  });

  // Init volume slider visuals
  updateVolSlider();

  function toggleFullscreen() {
    const playerContent = document.querySelector('.player-content');
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
      if (playerContent.requestFullscreen) {
        playerContent.requestFullscreen();
      } else if (playerContent.webkitRequestFullscreen) {
        playerContent.webkitRequestFullscreen();
      }
      playerContent.classList.add('fullscreen');
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
      playerContent.classList.remove('fullscreen');
    }
  }

  document.addEventListener('fullscreenchange', () => {
    const playerContent = document.querySelector('.player-content');
    if (!document.fullscreenElement) {
      playerContent.classList.remove('fullscreen');
    }
  });

  document.addEventListener('webkitfullscreenchange', () => {
    const playerContent = document.querySelector('.player-content');
    if (!document.webkitFullscreenElement) {
      playerContent.classList.remove('fullscreen');
    }
  });

  document.getElementById('ctrlFullscreen').addEventListener('click', toggleFullscreen);

  // --- Speed Control ---
  const ctrlSpeed = document.getElementById('ctrlSpeed');
  const speeds = [1, 1.25, 1.5, 2];
  let currentSpeedIndex = 0;

  ctrlSpeed.addEventListener('click', () => {
    currentSpeedIndex = (currentSpeedIndex + 1) % speeds.length;
    const newSpeed = speeds[currentSpeedIndex];
    ctrlSpeed.textContent = newSpeed + 'x';
    if (ytPlayer && ytPlayer.setPlaybackRate) {
      ytPlayer.setPlaybackRate(newSpeed);
    }
  });

  // --- Mute Toggle ---
  const ctrlMute = document.getElementById('ctrlMute');
  ctrlMute.addEventListener('click', () => {
    if (ytPlayer && ytPlayer.isMuted) {
      if (ytPlayer.isMuted()) {
        ytPlayer.unMute();
        updateMuteIcon(false);
      } else {
        ytPlayer.mute();
        updateMuteIcon(true);
      }
    }
  });

  function updateMuteIcon(isMuted) {
    if (isMuted) {
      ctrlMute.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor" width="22" height="22">
          <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>
        </svg>
      `;
    } else {
      ctrlMute.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor" width="22" height="22">
          <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
        </svg>
      `;
    }
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (!modal.classList.contains('active')) return;

    if (e.key === 'Escape') {
      closePlayer();
    } else if (e.key === 'ArrowRight' && ytPlayer && ytPlayer.getCurrentTime) {
      ytPlayer.seekTo(ytPlayer.getCurrentTime() + 10, true);
    } else if (e.key === 'ArrowLeft' && ytPlayer && ytPlayer.getCurrentTime) {
      ytPlayer.seekTo(Math.max(0, ytPlayer.getCurrentTime() - 10), true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      volSlider.value = Math.min(100, parseInt(volSlider.value) + 10);
      volSlider.dispatchEvent(new Event('input'));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      volSlider.value = Math.max(0, parseInt(volSlider.value) - 10);
      volSlider.dispatchEvent(new Event('input'));
    } else if (e.key === ' ' && ytPlayer && ytPlayer.getPlayerState) {
      e.preventDefault();
      playPauseBtn.click();
    } else if (e.key === 'f') {
      toggleFullscreen();
    }
  });

  // --- Request Video Logic ---
  const requestBtn = document.getElementById('requestVideoBtn');
  const requestOverlay = document.getElementById('requestOverlay');
  const closeRequestBtn = document.getElementById('closeRequestBtn');
  const requestUrlInput = document.getElementById('requestUrlInput');
  const submitRequestBtn = document.getElementById('submitRequestBtn');
  const requestStatus = document.getElementById('requestStatus');

  requestBtn.addEventListener('click', () => {
    requestOverlay.classList.remove('hidden');
    requestUrlInput.value = '';
    requestStatus.textContent = '';
    requestStatus.className = 'request-status';
    submitRequestBtn.disabled = true;
  });

  closeRequestBtn.addEventListener('click', () => {
    requestOverlay.classList.add('hidden');
  });

  requestOverlay.addEventListener('click', (e) => {
    if (e.target === requestOverlay) {
      requestOverlay.classList.add('hidden');
    }
  });

  requestUrlInput.addEventListener('input', () => {
    const val = requestUrlInput.value.trim();
    const vid = extractVideoID(val);
    if (vid) {
      submitRequestBtn.disabled = false;
    } else {
      submitRequestBtn.disabled = true;
    }
  });

  submitRequestBtn.addEventListener('click', async () => {
    const url = requestUrlInput.value.trim();
    const vid = extractVideoID(url);
    if (!vid) return;

    submitRequestBtn.disabled = true;
    requestStatus.textContent = 'שולח...';
    requestStatus.className = 'request-status';

    try {
      await addDoc(collection(db, 'videoRequests'), {
        videoId: vid,
        originalUrl: url,
        requestedAt: serverTimestamp(),
        status: 'pending'
      });
      requestStatus.textContent = 'תודה! הבקשה נשלחה בהצלחה 🎉';
      requestStatus.classList.add('success');
      setTimeout(() => {
        requestOverlay.classList.add('hidden');
      }, 2500);
    } catch (e) {
      console.error(e);
      requestStatus.textContent = 'שגיאה בשליחת הבקשה. נסה שוב.';
      requestStatus.classList.add('error');
      submitRequestBtn.disabled = false;
    }
  });

  // --- Contact System Logic ---
  const contactBtn = document.getElementById('contactSystemBtn');
  const contactOverlay = document.getElementById('contactOverlay');
  const closeContactBtn = document.getElementById('closeContactBtn');
  const contactMessageInput = document.getElementById('contactMessageInput');
  const contactEmailInput = document.getElementById('contactEmailInput');
  const submitContactBtn = document.getElementById('submitContactBtn');
  const contactStatus = document.getElementById('contactStatus');

  contactBtn.addEventListener('click', () => {
    contactOverlay.classList.remove('hidden');
    contactMessageInput.value = '';
    contactEmailInput.value = '';
    contactStatus.textContent = '';
    contactStatus.className = 'request-status';
    submitContactBtn.disabled = true;
  });

  closeContactBtn.addEventListener('click', () => {
    contactOverlay.classList.add('hidden');
  });

  contactOverlay.addEventListener('click', (e) => {
    if (e.target === contactOverlay) {
      contactOverlay.classList.add('hidden');
    }
  });

  const contactFileInput = document.getElementById('contactFileInput');
  const fileNameDisplay = document.getElementById('fileNameDisplay');

  contactFileInput.addEventListener('change', () => {
    if (contactFileInput.files.length > 0) {
      fileNameDisplay.textContent = contactFileInput.files[0].name;
    } else {
      fileNameDisplay.textContent = '';
    }
  });

  function validateContactForm() {
    const msg = contactMessageInput.value.trim();
    const email = contactEmailInput.value.trim();
    // Basic email regex
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (msg.length > 5 && emailValid) {
      submitContactBtn.disabled = false;
    } else {
      submitContactBtn.disabled = true;
    }
  }

  contactMessageInput.addEventListener('input', validateContactForm);
  contactEmailInput.addEventListener('input', validateContactForm);

  submitContactBtn.addEventListener('click', async () => {
    const message = contactMessageInput.value.trim();
    const email = contactEmailInput.value.trim();
    const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (message.length <= 5 || !emailValid) return;

    submitContactBtn.disabled = true;
    contactStatus.textContent = 'שולח...';
    contactStatus.className = 'request-status';

    try {
      let missingFileUrl = null;
      if (contactFileInput.files.length > 0) {
        contactStatus.textContent = 'מעלה קובץ...';
        const file = contactFileInput.files[0];
        const fileName = `${Date.now()}_${file.name}`;
        const fileRef = ref(storage, `contactScreenshots/${fileName}`);
        await uploadBytes(fileRef, file);
        missingFileUrl = await getDownloadURL(fileRef);
      }

      contactStatus.textContent = 'שולח פנייה...';

      await addDoc(collection(db, 'systemContacts'), {
        message: message,
        email: email,
        screenshotUrl: missingFileUrl,
        submittedAt: serverTimestamp(),
        status: 'new'
      });
      contactStatus.textContent = 'תודה! הפנייה נשלחה בהצלחה ✉️';
      contactStatus.classList.add('success');

      // reset form
      contactMessageInput.value = '';
      contactEmailInput.value = '';
      contactFileInput.value = '';
      fileNameDisplay.textContent = '';
      validateContactForm();

      setTimeout(() => {
        contactOverlay.classList.add('hidden');
      }, 2500);
    } catch (e) {
      console.error(e);
      contactStatus.textContent = 'שגיאה בשליחת הפנייה. נסה שוב לחצת?';
      contactStatus.classList.add('error');
      submitContactBtn.disabled = false;
    }
  });

});
