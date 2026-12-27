/*
 * Finds a Node on this computer that is new enough, or fetches one for HailIt alone, and starts it. Built twice:
 *   HailIt.exe     opens the page of HailIt, and shows a window while something is fetched;
 *   node\node.exe  stands where Node would be. Services start it, so they go on when people update or remove their Node.
 */
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <bcrypt.h>
#include <commctrl.h>
#include <shellapi.h>
#include <shlwapi.h>
#include <stdio.h>
#include <winhttp.h>

#define LONG_PATH 4096
#define NODE_DIRECTORY L"node-" NODE_VERSION
#define NPM L"node_modules\\npm\\bin\\npm-cli.js"

static wchar_t home[LONG_PATH];  /* where HailIt is installed */
static wchar_t shim[LONG_PATH];  /* node\node.exe in there */
static wchar_t node[LONG_PATH];  /* the one that was found */

#ifdef PAGE
static BOOL chinese(void) { return PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_CHINESE; }
static const wchar_t *say(const wchar_t *zh, const wchar_t *en) { return chinese() ? zh : en; }
#endif

/* ---- What is already there */

/* The version of a Node that is new enough and has npm, which updates and the connectors of agents need; 0 otherwise. */
static DWORD usable(const wchar_t *file) {
  if (!lstrcmpiW(file, shim)) return 0;
  wchar_t npm[LONG_PATH];
  lstrcpynW(npm, file, LONG_PATH);
  PathRemoveFileSpecW(npm);
  if (lstrlenW(npm) + 60 > LONG_PATH) return 0;
  lstrcatW(npm, L"\\" NPM);
  if (!PathFileExistsW(npm)) return 0;
  DWORD size = GetFileVersionInfoSizeW(file, NULL), version = 0;
  if (!size) return 0;
  void *info = HeapAlloc(GetProcessHeap(), 0, size);
  VS_FIXEDFILEINFO *fixed;
  UINT length;
  if (GetFileVersionInfoW(file, 0, size, info) && VerQueryValueW(info, L"\\", (void **)&fixed, &length)) version = fixed->dwFileVersionMS;
  HeapFree(GetProcessHeap(), 0, info);
  return version >= MAKELONG(13, 22) ? version : 0;
}

static BOOL take(const wchar_t *file) {
  if (!usable(file)) return FALSE;
  lstrcpynW(node, file, LONG_PATH);
  return TRUE;
}

/* The newest of the versions a version manager keeps: `<root>\<any>\<rest>`. The root may name a variable. */
static BOOL take_newest(const wchar_t *root, const wchar_t *rest) {
  wchar_t base[LONG_PATH], pattern[LONG_PATH], file[LONG_PATH];
  DWORD best = 0;
  if (!ExpandEnvironmentStringsW(root, base, LONG_PATH) || base[0] == L'%') return FALSE;
  _snwprintf(pattern, LONG_PATH, L"%ls\\*", base);
  WIN32_FIND_DATAW entry;
  HANDLE search = FindFirstFileW(pattern, &entry);
  if (search == INVALID_HANDLE_VALUE) return FALSE;
  do {
    _snwprintf(file, LONG_PATH, L"%ls\\%ls\\%ls", base, entry.cFileName, rest);
    DWORD version = usable(file);
    if (version > best) { best = version; lstrcpynW(node, file, LONG_PATH); }
  } while (FindNextFileW(search, &entry));
  FindClose(search);
  return best != 0;
}

static BOOL take_own(void) {
  wchar_t file[LONG_PATH];
  _snwprintf(file, LONG_PATH, L"%ls\\" NODE_DIRECTORY L"\\node.exe", home);
  return take(file);
}

static BOOL find_node(void) {
  if (take_own()) return TRUE;
  static wchar_t path[32768], file[LONG_PATH];
  if (GetEnvironmentVariableW(L"PATH", path, ARRAYSIZE(path))) {
    for (wchar_t *directory = path, *next; directory; directory = next) {
      next = wcschr(directory, L';');
      if (next) *next++ = 0;
      if (!*directory || lstrlenW(directory) + 12 > LONG_PATH) continue;
      lstrcpyW(file, directory);
      PathUnquoteSpacesW(file);
      PathAppendW(file, L"node.exe");
      if (take(file)) return TRUE;
    }
  }
  static const wchar_t *const places[] = { L"%NVM_SYMLINK%", L"%ProgramW6432%\\nodejs", L"%ProgramFiles%\\nodejs" };
  for (int i = 0; i < (int)ARRAYSIZE(places); i++) {
    if (ExpandEnvironmentStringsW(places[i], file, LONG_PATH - 12) && file[0] != L'%' && PathAppendW(file, L"node.exe") && take(file)) return TRUE;
  }
  return take_newest(L"%NVM_HOME%", L"node.exe") || take_newest(L"%APPDATA%\\nvm", L"node.exe") || take_newest(L"%LOCALAPPDATA%\\nvm", L"node.exe")
    || take_newest(L"%FNM_DIR%\\node-versions", L"installation\\node.exe") || take_newest(L"%APPDATA%\\fnm\\node-versions", L"installation\\node.exe")
    || take_newest(L"%LOCALAPPDATA%\\fnm\\node-versions", L"installation\\node.exe")
    || take_newest(L"%LOCALAPPDATA%\\Volta\\tools\\image\\node", L"node.exe");
}

/* ---- Fetching one */

static volatile LONG received, cancelled, finished;
static BOOL fetched;

/* Whether the file is complete and what nodejs.org published. */
static BOOL checked(const wchar_t *file) {
  HANDLE input = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  if (input == INVALID_HANDLE_VALUE) return FALSE;
  BCRYPT_ALG_HANDLE algorithm;
  BCRYPT_HASH_HANDLE hash;
  static BYTE buffer[65536];
  BYTE digest[32];
  char text[65];
  DWORD count;
  BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, NULL, 0);
  BCryptCreateHash(algorithm, &hash, NULL, 0, NULL, 0, 0);
  while (ReadFile(input, buffer, sizeof buffer, &count, NULL) && count) BCryptHashData(hash, buffer, count, 0);
  BCryptFinishHash(hash, digest, sizeof digest, 0);
  BCryptDestroyHash(hash);
  BCryptCloseAlgorithmProvider(algorithm, 0);
  CloseHandle(input);
  for (int i = 0; i < 32; i++) sprintf(text + 2 * i, "%02x", digest[i]);
  return !strcmp(text, NODE_SHA256);
}

/* Goes on where an earlier attempt stopped; gives up when less than `enough` bytes arrive within 15 seconds. */
static BOOL fetch(const wchar_t *source, const wchar_t *part, LONG enough) {
  wchar_t url[1024], host[256], path[1024], range[64];
  _snwprintf(url, ARRAYSIZE(url), L"%ls/" NODE_VERSION L"/" NODE_FILE, source);
  URL_COMPONENTS parts = { .dwStructSize = sizeof parts, .lpszHostName = host, .dwHostNameLength = ARRAYSIZE(host), .lpszUrlPath = path, .dwUrlPathLength = ARRAYSIZE(path) };
  if (!WinHttpCrackUrl(url, 0, 0, &parts)) return FALSE;
  HANDLE output = CreateFileW(part, GENERIC_WRITE, FILE_SHARE_READ, NULL, OPEN_ALWAYS, 0, NULL);
  if (output == INVALID_HANDLE_VALUE) return FALSE;
  LONG have = (LONG)GetFileSize(output, NULL);
  if (have >= NODE_SIZE) have = 0;
  _snwprintf(range, ARRAYSIZE(range), L"Range: bytes=%ld-", have);

  HINTERNET session = WinHttpOpen(L"HailIt", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, NULL, NULL, 0);
  WinHttpSetTimeouts(session, 10000, 10000, 15000, 15000);
  HINTERNET connection = WinHttpConnect(session, host, parts.nPort, 0);
  HINTERNET request = WinHttpOpenRequest(connection, L"GET", path, NULL, NULL, NULL, parts.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0);
  DWORD status = 0, length = sizeof status, count = 0;
  if (WinHttpSendRequest(request, range, (DWORD)-1, NULL, 0, 0, 0) && WinHttpReceiveResponse(request, NULL)
      && WinHttpQueryHeaders(request, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, NULL, &status, &length, NULL) && (status == 200 || status == 206)) {
    if (status == 200) have = 0;
    SetFilePointer(output, have, NULL, FILE_BEGIN);
    SetEndOfFile(output);
    static BYTE buffer[65536];
    ULONGLONG since = GetTickCount64();
    LONG mark = have;
    while (!cancelled && WinHttpReadData(request, buffer, sizeof buffer, &count) && count) {
      DWORD written;
      if (!WriteFile(output, buffer, count, &written, NULL)) break;
      have += (LONG)count;
      InterlockedExchange(&received, have);
      if (GetTickCount64() - since > 15000) {
        if (have - mark < enough) break;
        since = GetTickCount64();
        mark = have;
      }
    }
  }
  WinHttpCloseHandle(request);
  WinHttpCloseHandle(connection);
  WinHttpCloseHandle(session);
  CloseHandle(output);
  if (cancelled) return FALSE;
  if (checked(part)) return TRUE;
  if (have >= NODE_SIZE) DeleteFileW(part);
  return FALSE;
}

static DWORD run(wchar_t *command, DWORD flags) {
  STARTUPINFOW startup = { .cb = sizeof startup };
  PROCESS_INFORMATION process;
  DWORD code = 1;
  if (!CreateProcessW(NULL, command, NULL, NULL, FALSE, flags, NULL, NULL, &startup, &process)) return code;
  WaitForSingleObject(process.hProcess, INFINITE);
  GetExitCodeProcess(process.hProcess, &code);
  CloseHandle(process.hThread);
  CloseHandle(process.hProcess);
  return code;
}

static void remove_directory(const wchar_t *directory) {
  wchar_t from[LONG_PATH + 1] = { 0 };
  lstrcpynW(from, directory, LONG_PATH);
  SHFILEOPSTRUCTW operation = { .wFunc = FO_DELETE, .pFrom = from, .fFlags = FOF_NO_UI };
  SHFileOperationW(&operation);
}

/* With the tar of Windows, which reads zip files as well. */
static BOOL unpack(const wchar_t *part) {
  wchar_t windows[MAX_PATH], tar[LONG_PATH], next[LONG_PATH], from[LONG_PATH], to[LONG_PATH];
  static wchar_t command[3 * LONG_PATH];
  GetWindowsDirectoryW(windows, MAX_PATH);
  /* A 32-bit program sees the system's own programs only here. */
  _snwprintf(tar, LONG_PATH, L"%ls\\Sysnative\\tar.exe", windows);
  if (!PathFileExistsW(tar)) _snwprintf(tar, LONG_PATH, L"%ls\\System32\\tar.exe", windows);
  _snwprintf(next, LONG_PATH, L"%ls\\node.next", home);
  _snwprintf(from, LONG_PATH, L"%ls\\" NODE_FOLDER, next);
  _snwprintf(to, LONG_PATH, L"%ls\\" NODE_DIRECTORY, home);
  remove_directory(next);
  CreateDirectoryW(next, NULL);
  _snwprintf(command, ARRAYSIZE(command), L"\"%ls\" -xf \"%ls\" -C \"%ls\"", tar, part, next);
  if (run(command, CREATE_NO_WINDOW)) return FALSE;
  remove_directory(to);
  if (!MoveFileExW(from, to, 0)) return FALSE;
  remove_directory(next);
  DeleteFileW(part);
  return TRUE;
}

static DWORD WINAPI fetch_node(void *unused) {
  (void)unused;
  static const wchar_t *const sources[] = { NODE_SOURCES };
  wchar_t part[LONG_PATH];
  _snwprintf(part, LONG_PATH, L"%ls\\" NODE_FILE L".part", home);
  fetched = checked(part);
  for (int i = 0; !fetched && !cancelled && i < (int)ARRAYSIZE(sources); i++) {
    /* Slower than this, the next source is worth a try; from the last one anything will do. */
    fetched = fetch(sources[i], part, i + 1 < (int)ARRAYSIZE(sources) ? 1000000 : 1);
  }
  fetched = fetched && unpack(part) && take_own();
  InterlockedExchange(&finished, 1);
  return 0;
}

#ifdef PAGE

static HRESULT CALLBACK watch(HWND window, UINT message, WPARAM first, LPARAM second, LONG_PTR data) {
  (void)second; (void)data;
  if (message == TDN_TIMER) {
    SendMessageW(window, TDM_SET_PROGRESS_BAR_POS, (WPARAM)(received / (NODE_SIZE / 100)), 0);
    if (finished) SendMessageW(window, TDM_CLICK_BUTTON, IDCANCEL, 0);
  }
  if (message == TDN_BUTTON_CLICKED && first == IDCANCEL && !finished) InterlockedExchange(&cancelled, 1);
  return S_OK;
}

static BOOL fetch_with_window(void) {
  wchar_t text[512];
  _snwprintf(text, ARRAYSIZE(text), say(
    L"这台电脑还缺 Node.js，HailIt 靠它运行。正在下载，约 %d MB，只需要这一次。",
    L"HailIt runs on Node.js, which this computer does not have yet. Downloading about %d MB, just this once."), NODE_SIZE / 1000000);
  for (;;) {
    finished = 0;
    HANDLE worker = CreateThread(NULL, 0, fetch_node, NULL, 0, NULL);
    TASKDIALOGCONFIG progress = {
      .cbSize = sizeof progress, .hInstance = GetModuleHandleW(NULL), .pszWindowTitle = L"HailIt", .pszMainIcon = MAKEINTRESOURCEW(1),
      .pszMainInstruction = say(L"正在准备 HailIt", L"Getting HailIt ready"), .pszContent = text,
      .dwFlags = TDF_SHOW_PROGRESS_BAR | TDF_CALLBACK_TIMER | TDF_ALLOW_DIALOG_CANCELLATION | TDF_CAN_BE_MINIMIZED,
      .dwCommonButtons = TDCBF_CANCEL_BUTTON, .pfCallback = watch,
    };
    TaskDialogIndirect(&progress, NULL, NULL, NULL);
    WaitForSingleObject(worker, INFINITE);
    CloseHandle(worker);
    if (fetched) return TRUE;
    if (cancelled) return FALSE;
    int pressed = 0;
    TaskDialog(NULL, NULL, L"HailIt", say(L"Node.js 没有下载成功", L"Node.js could not be downloaded"),
      say(L"请检查网络，然后重试；已下载的部分会接着用。", L"Check the connection and try again; it goes on from where it stopped."),
      TDCBF_RETRY_BUTTON | TDCBF_CLOSE_BUTTON, TD_WARNING_ICON, &pressed);
    if (pressed != IDRETRY) return FALSE;
  }
}

#endif

/* ---- */

/* Becomes that Node as far as Windows allows: same input and output, same exit code, and neither outlives the other. */
static DWORD start(const wchar_t *arguments, BOOL wait) {
  static wchar_t command[32768], path[32768];
  wchar_t directory[LONG_PATH];
  SetEnvironmentVariableW(L"HAILIT_NODE", shim);
  lstrcpynW(directory, node, LONG_PATH);
  PathRemoveFileSpecW(directory);
  DWORD length = GetEnvironmentVariableW(L"PATH", path, ARRAYSIZE(path));
  if (length + lstrlenW(directory) + 2 < ARRAYSIZE(path)) {
    if (length) lstrcatW(path, L";");
    lstrcatW(path, directory);
    SetEnvironmentVariableW(L"PATH", path);
  }
  _snwprintf(command, ARRAYSIZE(command) - 1, L"\"%ls\" %ls", node, arguments);

  STARTUPINFOW startup;
  PROCESS_INFORMATION process;
  GetStartupInfoW(&startup);
  startup.lpReserved = NULL;
  if (!CreateProcessW(node, command, NULL, NULL, wait, CREATE_SUSPENDED | (wait ? 0 : CREATE_NO_WINDOW), NULL, NULL, &startup, &process)) return 1;
  DWORD code = 0;
  if (wait) {
    /* What Node starts is not part of this: an update has to outlive the bot that asked for it. */
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = { .BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK };
    HANDLE job = CreateJobObjectW(NULL, NULL);
    SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits);
    AssignProcessToJobObject(job, process.hProcess);
  }
  ResumeThread(process.hThread);
  if (wait) {
    WaitForSingleObject(process.hProcess, INFINITE);
    GetExitCodeProcess(process.hProcess, &code);
  }
  return code;
}

#ifdef PAGE

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, wchar_t *line, int show) {
  (void)instance; (void)previous; (void)line; (void)show;
  static wchar_t arguments[LONG_PATH + 64];
  GetModuleFileNameW(NULL, home, LONG_PATH);
  PathRemoveFileSpecW(home);
  _snwprintf(shim, LONG_PATH, L"%ls\\node\\node.exe", home);
  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  if (!find_node()) {
    HANDLE turn = CreateMutexW(NULL, FALSE, L"Local\\HailItNode");
    WaitForSingleObject(turn, INFINITE);
    BOOL ready = take_own() || fetch_with_window();
    ReleaseMutex(turn);
    if (!ready) return 1;
  }
  _snwprintf(arguments, ARRAYSIZE(arguments), L"\"%ls\\app\\node_modules\\hailit\\bin\\hailit.mjs\" open", home);
  return (int)start(arguments, FALSE);
}

#else

/* Node handles these itself, and this program ends when Node does. */
static BOOL WINAPI leave_to_node(DWORD event) { (void)event; return TRUE; }

int wmain(void) {
  GetModuleFileNameW(NULL, shim, LONG_PATH);
  lstrcpynW(home, shim, LONG_PATH);
  PathRemoveFileSpecW(home);
  PathRemoveFileSpecW(home);
  SetConsoleCtrlHandler(leave_to_node, TRUE);
  if (!find_node()) {
    if (GetEnvironmentVariableW(L"HAILIT_NO_DOWNLOAD", NULL, 0)) return 1;
    /* Bot and guardian may both start here at once; the second one waits for what the first one fetches. */
    HANDLE turn = CreateMutexW(NULL, FALSE, L"Local\\HailItNode");
    WaitForSingleObject(turn, INFINITE);
    if (!take_own()) fetch_node(NULL);
    ReleaseMutex(turn);
    if (!*node) { fputs("HailIt: Node.js could not be downloaded\n", stderr); return 1; }
  }
  return (int)start(PathGetArgsW(GetCommandLineW()), TRUE);
}

#endif
