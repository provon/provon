import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron';

export interface DesktopMenuOptions {
  readonly openAgents: () => void;
  readonly openWorkbench: () => void;
  readonly openServerSettings: () => void;
  readonly checkForUpdates: () => void;
  readonly devTools: boolean;
}

export function installDesktopMenu(options: DesktopMenuOptions): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { label: 'Check for Updates…', click: options.checkForUpdates },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'Workspace',
      submenu: [
        { label: 'Open Provon', click: options.openWorkbench },
        { label: 'Agents on This Computer…', click: options.openAgents },
        { type: 'separator' as const },
        { label: 'Change Server…', click: options.openServerSettings },
      ],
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
        ...(options.devTools ? [{ role: 'toggleDevTools' as const }] : []),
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
      submenu: [
        ...(isMac ? [{ role: 'close' as const }] : []),
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
    {
      label: 'Help',
      submenu: [
        ...(isMac
          ? []
          : [
              { label: 'Check for Updates…', click: options.checkForUpdates },
              { type: 'separator' as const },
            ]),
        {
          label: 'Documentation',
          click: () => void shell.openExternal('https://docs.provon.dev'),
        },
        {
          label: 'Report an Issue',
          click: () => void shell.openExternal('https://github.com/provon/provon/issues/new'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
