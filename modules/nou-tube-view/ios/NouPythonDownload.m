#import <JavaScriptCore/JavaScriptCore.h>
#import <Python/Python.h>
#import "NouPythonDownload.h"

static void NouDownloadError(NSError **error, NSString *message) {
  if (error) {
    *error = [NSError errorWithDomain:@"NouTube.YtDlp" code:1
                             userInfo:@{NSLocalizedDescriptionKey: message}];
  }
}

static PyObject *NouPyProgressCallback(PyObject *self, PyObject *args) {
  double percent = 0;
  const char *line = "";
  if (!PyArg_ParseTuple(args, "ds", &percent, &line)) return NULL;
  NouDownloadProgressHandler handler = (__bridge NouDownloadProgressHandler)PyCapsule_GetPointer(self, "nou.progress");
  if (!handler) return NULL;
  return PyBool_FromLong(handler(percent, line ? @(line) : @""));
}

static PyMethodDef NouPyProgressMethodDef = {
  "nou_progress", NouPyProgressCallback, METH_VARARGS, NULL
};

// Evaluates a script in a fresh context, which has no network or file access, and
// returns what it passed to console.log. Gives up after a minute, where the solver
// normally takes seconds: a script can't be interrupted, but it must not block the
// downloads queued after it.
static NSString *NouEvaluateScript(NSString *script, NSString **failure) {
  __block NSString *output = nil;
  __block NSString *exception = nil;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  // The solver walks the player's syntax tree recursively, so give it more room
  // than the 512 KB stack of a dispatch queue thread.
  NSThread *thread = [[NSThread alloc] initWithBlock:^{
    @autoreleasepool {
      NSMutableArray<NSString *> *lines = [NSMutableArray array];
      JSContext *context = [[JSContext alloc] init];
      JSValue *console = [JSValue valueWithNewObjectInContext:context];
      console[@"log"] = ^(NSString *line) { [lines addObject:line ?: @""]; };
      context[@"console"] = console;
      context.exceptionHandler = ^(JSContext *_, JSValue *value) {
        exception = [value toString] ?: @"Unknown JavaScript error";
      };
      [context evaluateScript:script];
      output = [lines componentsJoinedByString:@"\n"];
    }
    dispatch_semaphore_signal(done);
  }];
  thread.stackSize = 8 * 1024 * 1024;
  thread.qualityOfService = NSQualityOfServiceUserInitiated;
  [thread start];
  if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC)) != 0) {
    *failure = @"The script timed out";
    return nil;
  }
  *failure = exception;
  return output;
}

static PyObject *NouPyRunJS(PyObject *self, PyObject *args) {
  const char *source = NULL;
  if (!PyArg_ParseTuple(args, "s", &source)) return NULL;
  NSString *script = @(source);
  NSString *failure = nil;
  NSString *output = nil;
  PyThreadState *state = PyEval_SaveThread();
  output = NouEvaluateScript(script, &failure);
  PyEval_RestoreThread(state);
  if (failure) {
    PyErr_SetString(PyExc_RuntimeError, failure.UTF8String);
    return NULL;
  }
  return PyUnicode_FromString(output.UTF8String);
}

static PyMethodDef NouPyRunJSMethodDef = {
  "nou_run_js", NouPyRunJS, METH_VARARGS, NULL
};

static PyObject *NouPyRemux(PyObject *self, PyObject *args) {
  const char *source = NULL;
  const char *destination = NULL;
  if (!PyArg_ParseTuple(args, "ss", &source, &destination)) return NULL;
  NouRemuxHandler handler = (__bridge NouRemuxHandler)PyCapsule_GetPointer(self, "nou.remux");
  if (!handler) return NULL;
  NSString *from = @(source);
  NSString *to = @(destination);
  NSString *failure = nil;
  PyThreadState *state = PyEval_SaveThread();
  failure = handler(from, to);
  PyEval_RestoreThread(state);
  if (failure) {
    PyErr_SetString(PyExc_RuntimeError, failure.UTF8String);
    return NULL;
  }
  Py_RETURN_NONE;
}

static PyMethodDef NouPyRemuxMethodDef = {
  "nou_remux", NouPyRemux, METH_VARARGS, NULL
};

@implementation NouPythonDownload

+ (BOOL)initializePython:(NSError **)error {
  static dispatch_once_t once;
  static NSString *initializationError;
  dispatch_once(&once, ^{
    NSString *home = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"python"];
    NSString *packages = [home stringByAppendingPathComponent:@"app_packages"];
    NSString *stdlib = [home stringByAppendingPathComponent:@"lib/python3.13"];
    NSString *dynload = [stdlib stringByAppendingPathComponent:@"lib-dynload"];

    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.write_bytecode = 0;
    config.site_import = 0;
    config.module_search_paths_set = 1;
    PyStatus status = PyConfig_SetBytesString(&config, &config.home, home.fileSystemRepresentation);
    if (!PyStatus_Exception(status)) {
      // CPython's Apple framework loader resolves extension modules relative to this path.
      status = PyConfig_SetBytesString(&config, &config.executable,
                                      NSBundle.mainBundle.executablePath.fileSystemRepresentation);
    }
    for (NSString *path in @[stdlib, dynload, packages]) {
      if (PyStatus_Exception(status)) break;
      wchar_t *value = Py_DecodeLocale(path.fileSystemRepresentation, NULL);
      if (!value) {
        status = PyStatus_NoMemory();
        break;
      }
      status = PyWideStringList_Append(&config.module_search_paths, value);
      PyMem_RawFree(value);
    }
    if (!PyStatus_Exception(status)) status = Py_InitializeFromConfig(&config);
    if (PyStatus_Exception(status)) {
      initializationError = status.err_msg ? @(status.err_msg) : @"Couldn't initialize Python";
    } else {
      // Later requests may run on a different thread. Release the initial GIL.
      PyEval_SaveThread();
    }
    PyConfig_Clear(&config);
  });
  if (initializationError) {
    NouDownloadError(error, initializationError);
    return NO;
  }
  return YES;
}

/// Calls a function of nou_download.py that returns a string. `arguments` runs
/// with the GIL held and returns a new reference to the argument tuple.
+ (NSString *)call:(const char *)name
         arguments:(PyObject *(^)(void))arguments
             error:(NSError **)error {
  if (![self initializePython:error]) return nil;

  PyGILState_STATE gil = PyGILState_Ensure();
  PyObject *module = PyImport_ImportModule("nou_download");
  PyObject *function = module ? PyObject_GetAttrString(module, name) : NULL;
  PyObject *args = function ? arguments() : NULL;
  PyObject *result = args ? PyObject_CallObject(function, args) : NULL;
  const char *text = result ? PyUnicode_AsUTF8(result) : NULL;
  NSString *value = text ? @(text) : nil;
  if (!value) {
    PyObject *exception = PyErr_GetRaisedException();
    PyObject *description = exception ? PyObject_Str(exception) : NULL;
    const char *message = description ? PyUnicode_AsUTF8(description) : NULL;
    NouDownloadError(error, message ? @(message) : @"yt-dlp failed");
    Py_XDECREF(description);
    Py_XDECREF(exception);
    PyErr_Clear();
  }
  Py_XDECREF(result);
  Py_XDECREF(args);
  Py_XDECREF(function);
  Py_XDECREF(module);
  PyGILState_Release(gil);
  return value;
}

/// A Python function backed by a block, which has to outlive it.
static PyObject *NouPyBlockFunction(PyMethodDef *method, id block, const char *name) {
  PyObject *capsule = PyCapsule_New((__bridge void *)block, name, NULL);
  PyObject *function = capsule ? PyCFunction_New(method, capsule) : NULL;
  Py_XDECREF(capsule);
  return function;
}

+ (NSString *)listFormats:(NSString *)url proxy:(NSString *)proxy error:(NSError **)error {
  return [self call:"list_formats" arguments:^PyObject *{
    // "N" hands over the new references, and fails when one of them is NULL.
    return Py_BuildValue("(szN)", url.UTF8String, proxy.UTF8String, PyCFunction_New(&NouPyRunJSMethodDef, NULL));
  } error:error];
}

+ (NSString *)downloadURL:(NSString *)url
                 formatId:(NSString *)formatId
                directory:(NSString *)directory
                    proxy:(NSString *)proxy
                 progress:(NouDownloadProgressHandler)progress
                    remux:(NouRemuxHandler)remux
                    error:(NSError **)error {
  return [self call:"download" arguments:^PyObject *{
    return Py_BuildValue("(ssszNNN)", url.UTF8String, formatId.UTF8String, directory.UTF8String, proxy.UTF8String,
                         PyCFunction_New(&NouPyRunJSMethodDef, NULL),
                         NouPyBlockFunction(&NouPyProgressMethodDef, progress, "nou.progress"),
                         NouPyBlockFunction(&NouPyRemuxMethodDef, remux, "nou.remux"));
  } error:error];
}

@end
