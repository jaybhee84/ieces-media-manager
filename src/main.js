const { app, BrowserWindow, ipcMain, shell, dialog, Menu } = require('electron')
const path = require('path')
const { autoUpdater } = require('electron-updater')
const fs = require('fs')
const os = require('os')
const { spawn } = require('child_process')

// The packaged binary lives outside app.asar (see build.asarUnpack).
const ffmpegPath = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked')

// Keep videos small so Supabase storage lasts: ≤720p, ≤30 fps, ~1 Mbps cap.
const MAX_VIDEO_SECONDS = 5 * 60
const MAX_VIDEO_BYTES = 45 * 1024 * 1024 // under Supabase's 50 MB upload limit
const VIDEO_ARGS = [
  '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2',
  '-fpsmax', '30',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '28',
  '-maxrate', '1M', '-bufsize', '2M',
  '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '64k', '-ac', '1',
  '-map_metadata', '-1',
  '-movflags', '+faststart',
]

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

let mainWindow
let manualUpdateCheck = false

function createApplicationMenu() {
  const template = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates',
          click: async () => {
            if (isDev) {
              await dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'Check for Updates',
                message: 'Update checks are available in the installed app.',
              })
              return
            }

            manualUpdateCheck = true
            try {
              await autoUpdater.checkForUpdates()
            } catch (error) {
              manualUpdateCheck = false
              await dialog.showMessageBox(mainWindow, {
                type: 'error',
                title: 'Update Check Failed',
                message: 'The app could not check for updates.',
                detail: error.message,
              })
            }
          },
        },
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 650,
    title: 'IECES Media Manager',
    // Window & Taskbar icon configuration
    icon: path.join(__dirname, '../public/iecesmediamanager.png'),
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
  })

  if (isDev) {
    mainWindow.webContents.openDevTools()

    const loadDevServer = async () => {
      try {
        await mainWindow.loadURL('http://localhost:5173')
      } catch (err) {
        console.log('Vite dev server not ready, retrying in 1 second...')
        setTimeout(loadDevServer, 1000)
      }
    }

    loadDevServer()
  } else {
    // Loads built Vite production output relative to src/main.js
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(() => {
  createWindow()
  createApplicationMenu()

  if (!isDev) {
    // Offline or no release yet: try again on the next launch.
    autoUpdater.checkForUpdatesAndNotify().catch((error) => console.error(error))
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// IPC: pick image files
ipcMain.handle('pick-images', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Photos',
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    properties: ['openFile', 'multiSelections'],
  })
  if (result.canceled) return []
  return result.filePaths.map((fp) => ({
    path: fp,
    name: path.basename(fp),
    data: fs.readFileSync(fp).toString('base64'),
    mime: fp.match(/\.png$/i)
      ? 'image/png'
      : fp.match(/\.webp$/i)
      ? 'image/webp'
      : 'image/jpeg',
  }))
})

function toSeconds(h, m, s) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

function compressVideo(input, output, onProgress) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-y', '-i', input, ...VIDEO_ARGS, output])
    let duration = 0
    let log = ''
    let tooLong = false

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString()
      log = (log + text).slice(-4000)

      const d = text.match(/Duration: (\d+):(\d+):([\d.]+)/)
      if (d && !duration) {
        duration = toSeconds(d[1], d[2], d[3])
        if (duration > MAX_VIDEO_SECONDS) {
          tooLong = true
          proc.kill()
        }
      }
      const t = text.match(/time=(\d+):(\d+):([\d.]+)/g)
      if (t && duration) {
        const [, h, m, s] = t[t.length - 1].match(/(\d+):(\d+):([\d.]+)/)
        onProgress(Math.min(1, toSeconds(h, m, s) / duration))
      }
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (tooLong) {
        reject(new Error(`Videos can be at most ${MAX_VIDEO_SECONDS / 60} minutes long.`))
      } else if (code !== 0) {
        reject(new Error(`Could not convert this video.\n${log.trim().split('\n').pop()}`))
      } else {
        resolve()
      }
    })
  })
}

// IPC: pick videos and compress each one to a small web MP4
ipcMain.handle('pick-videos', async (event) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Videos',
    filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'wmv', '3gp'] }],
    properties: ['openFile', 'multiSelections'],
  })
  if (result.canceled) return []

  const videos = []
  for (const [index, input] of result.filePaths.entries()) {
    const name = path.basename(input)
    const output = path.join(os.tmpdir(), `ieces-video-${Date.now()}-${index}.mp4`)
    const report = (progress) =>
      event.sender.send('video-progress', { name, index, total: result.filePaths.length, progress })

    try {
      report(0)
      await compressVideo(input, output, report)
      const data = fs.readFileSync(output)
      if (data.length > MAX_VIDEO_BYTES) {
        throw new Error('This video is still too large after compression. Please trim it and try again.')
      }
      videos.push({ name: name.replace(/\.[^.]+$/, '.mp4'), data, originalSize: fs.statSync(input).size })
    } catch (error) {
      videos.push({ name, error: error.message })
    } finally {
      fs.rm(output, { force: true }, () => {})
    }
  }
  return videos
})

// IPC: open URL in browser
ipcMain.handle('open-url', async (_, url) => {
  if (new URL(url).protocol !== 'https:') throw new Error('Only https links can be opened.')
  await shell.openExternal(url)
})

// Auto-updater events
autoUpdater.on('update-available', () => {
  mainWindow?.webContents.send('update-available')

  if (manualUpdateCheck) {
    manualUpdateCheck = false
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Update Available',
      message: 'A new version is available.',
      detail: 'It is downloading in the background. The app will let you know when it is ready to install.',
    })
  }
})
autoUpdater.on('update-not-available', () => {
  if (!manualUpdateCheck) return

  manualUpdateCheck = false
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'No Updates Available',
    message: `IECES Media Manager ${app.getVersion()} is up to date.`,
  })
})
autoUpdater.on('update-downloaded', () => {
  mainWindow?.webContents.send('update-downloaded')
})

ipcMain.handle('install-update', () => {
  autoUpdater.quitAndInstall()
})
