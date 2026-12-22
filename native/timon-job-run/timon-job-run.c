/*
 * timon-job-run: runs one program inside a Windows Job Object that ends every
 * process of the launch, whatever happens to it.
 *
 *   timon-job-run.exe -- <application> <command line>
 *   timon-job-run.exe --hold <job name>
 *   timon-job-run.exe --join <job name> -- <application> <command line>
 *   timon-job-run.exe --version
 *
 * <application> is the absolute path of the program (CreateProcess's
 * lpApplicationName: no search, no current folder first). <command line> is
 * the complete line the program receives, its own name first, exactly as the
 * daemon would have handed it to CreateProcess (orchestrator/src/host/
 * job-run.ts builds it).
 *
 * Why a launcher: a process must enter the job before it runs, or a child it
 * creates first escapes the job. Node cannot start a process suspended, so the
 * daemon cannot do it itself (docs/KILL-TREE.md).
 *
 *   1. a job with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE and no breakaway allowed:
 *      CREATE_BREAKAWAY_FROM_JOB fails for every process inside;
 *   2. CreateProcess(CREATE_SUSPENDED), AssignProcessToJobObject, ResumeThread;
 *   3. wait for the program, TerminateJobObject for what it left running,
 *      exit with its exit code.
 *
 * Only this launcher holds the job's handle. Killed (`taskkill /F` at the
 * caller's deadline), or killed with the daemon (libuv keeps every child of
 * the daemon in its own kill-on-close job), its handle closes and Windows
 * ends every process of the job.
 *
 * Standard handles: the program inherits the launcher's, so its output goes
 * straight to the daemon's pipes. Nothing else the launcher holds is
 * inheritable.
 *
 * A mission whose CLI runs one process per turn (Codex) would lose its job at
 * the end of every turn, and with it what a turn left running in the
 * background, which POSIX keeps until the mission ends. For those, the job
 * outlives the launcher:
 *
 *   --hold <name>  creates the named job, writes "ready" on stdout, and holds
 *                  it until its stdin closes (or it is killed, or the daemon
 *                  dies), then ends every process in it. One per mission.
 *   --join <name>  runs the program in that job instead of a job of its own,
 *                  and leaves it alone when the program exits.
 *
 * The name must start with "Local\\timon-mission-": nothing else is a job of ours.
 *
 * Exit codes of its own: 125 when the job could not be set up (nothing of the
 * program ran: the daemon may run it without the launcher), 127 when the
 * program could not be started, 126 when the named job to join does not
 * exist (anymore). All write one line starting with "timon-job-run: " to stderr.
 */
#define WIN32_LEAN_AND_MEAN
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#define TIMON_JOB_RUN_VERSION "2"
#define EXIT_SETUP 125
#define EXIT_NO_JOB 126
#define EXIT_START 127

static void say(const char *step, DWORD error)
{
    fprintf(stderr, "timon-job-run: %s failed (error %lu)\n", step, (unsigned long)error);
    fflush(stderr);
}

static void usage(void)
{
    fprintf(stderr, "timon-job-run: usage: timon-job-run [--join <job name>] -- <application> <command line> | --hold <job name>\n");
    fflush(stderr);
}

#define JOB_NAME_PREFIX L"Local\\timon-mission-"

static int valid_job_name(const wchar_t *name)
{
    size_t prefix = wcslen(JOB_NAME_PREFIX);
    size_t length = wcslen(name);
    if (length <= prefix || length > 200 || wcsncmp(name, JOB_NAME_PREFIX, prefix) != 0) return 0;
    for (size_t i = prefix; i < length; i++) {
        wchar_t c = name[i];
        if (!((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') || c == L'-' || c == L'_')) return 0;
    }
    return 1;
}

static HANDLE create_job(const wchar_t *name)
{
    HANDLE job = CreateJobObjectW(NULL, name);
    if (job == NULL) {
        say("CreateJobObject", GetLastError());
        return NULL;
    }
    if (name != NULL && GetLastError() == ERROR_ALREADY_EXISTS) {
        /* A name somebody else already holds is not a job this launcher set up. */
        say("CreateJobObject (name taken)", ERROR_ALREADY_EXISTS);
        CloseHandle(job);
        return NULL;
    }
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
    ZeroMemory(&limits, sizeof limits);
    /* No JOB_OBJECT_LIMIT_BREAKAWAY_OK nor SILENT_BREAKAWAY_OK: nothing leaves. */
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits)) {
        say("SetInformationJobObject", GetLastError());
        CloseHandle(job);
        return NULL;
    }
    return job;
}

/* Holds the named job until stdin closes, then ends everything in it. */
static int hold(const wchar_t *name)
{
    HANDLE job = create_job(name);
    if (job == NULL) return EXIT_SETUP;
    printf("ready\n");
    fflush(stdout);
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    char buffer[64];
    DWORD got;
    if (in != NULL && in != INVALID_HANDLE_VALUE) {
        while (ReadFile(in, buffer, sizeof buffer, &got, NULL) && got > 0) { /* nothing is expected */ }
    }
    TerminateJobObject(job, 1);
    CloseHandle(job);
    return 0;
}

int wmain(int argc, wchar_t **argv)
{
    if (argc == 2 && wcscmp(argv[1], L"--version") == 0) {
        printf("timon-job-run %s\n", TIMON_JOB_RUN_VERSION);
        return 0;
    }
    if (argc == 3 && wcscmp(argv[1], L"--hold") == 0) {
        if (!valid_job_name(argv[2])) { usage(); return EXIT_SETUP; }
        return hold(argv[2]);
    }
    const wchar_t *joined = NULL;
    int first = 1;
    if (argc >= 3 && wcscmp(argv[1], L"--join") == 0) {
        if (!valid_job_name(argv[2])) { usage(); return EXIT_SETUP; }
        joined = argv[2];
        first = 3;
    }
    if (argc != first + 3 || wcscmp(argv[first], L"--") != 0 || argv[first + 1][0] == L'\0' || argv[first + 2][0] == L'\0') {
        usage();
        return EXIT_SETUP;
    }
    const wchar_t *application = argv[first + 1];
    /* CreateProcessW may write into the command line: it gets its own copy. */
    size_t length = wcslen(argv[first + 2]);
    wchar_t *command = (wchar_t *)calloc(length + 1, sizeof(wchar_t));
    if (command == NULL) {
        say("allocation", ERROR_NOT_ENOUGH_MEMORY);
        return EXIT_SETUP;
    }
    memcpy(command, argv[first + 2], length * sizeof(wchar_t));

    HANDLE job;
    if (joined != NULL) {
        job = OpenJobObjectW(JOB_OBJECT_ASSIGN_PROCESS | JOB_OBJECT_TERMINATE, FALSE, joined);
        if (job == NULL) {
            /* The holder is gone, the mission is over: not a refusal of the machine. */
            say("OpenJobObject", GetLastError());
            free(command);
            return EXIT_NO_JOB;
        }
    } else {
        job = create_job(NULL);
    }
    if (job == NULL) {
        free(command);
        return EXIT_SETUP;
    }

    STARTUPINFOW startup;
    ZeroMemory(&startup, sizeof startup);
    startup.cb = sizeof startup;
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    PROCESS_INFORMATION child;
    ZeroMemory(&child, sizeof child);

    if (!CreateProcessW(application, command, NULL, NULL, TRUE, CREATE_SUSPENDED, NULL, NULL, &startup, &child)) {
        say("CreateProcess", GetLastError());
        CloseHandle(job);
        free(command);
        return EXIT_START;
    }
    free(command);

    if (!AssignProcessToJobObject(job, child.hProcess)) {
        /* Still suspended: it has run nothing, and it never will. */
        say("AssignProcessToJobObject", GetLastError());
        TerminateProcess(child.hProcess, EXIT_SETUP);
        WaitForSingleObject(child.hProcess, INFINITE);
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        CloseHandle(job);
        return EXIT_SETUP;
    }
    if (ResumeThread(child.hThread) == (DWORD)-1) {
        say("ResumeThread", GetLastError());
        /* In the mission's job, only this program goes: the rest of the job is not ours to end. */
        if (joined == NULL) TerminateJobObject(job, EXIT_SETUP);
        else TerminateProcess(child.hProcess, EXIT_SETUP);
        CloseHandle(child.hThread);
        CloseHandle(child.hProcess);
        CloseHandle(job);
        return EXIT_SETUP;
    }
    CloseHandle(child.hThread);

    WaitForSingleObject(child.hProcess, INFINITE);
    DWORD code = 1;
    if (!GetExitCodeProcess(child.hProcess, &code)) code = 1;
    /* What the program left running ends with it, unless the job is the mission's: its holder ends it. */
    if (joined == NULL) TerminateJobObject(job, 1);
    CloseHandle(child.hProcess);
    CloseHandle(job);
    return (int)code;
}
