// @version 4.22.5

import { ipcMain } from 'electron'

// 正向夹具：apps/desktop 布局下的裸 IPC，必须被扫描器报错。
ipcMain.handle('fixture:undeclared-channel', () => 'bad')
