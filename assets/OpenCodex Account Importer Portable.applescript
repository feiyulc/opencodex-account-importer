property routeFlag : "__ROUTE_FLAG__"

on appResourcesPath()
  set appPath to POSIX path of (path to me)
  return appPath & "Contents/Resources/"
end appResourcesPath

on safeSystemAttribute(attributeName)
  try
    return system attribute attributeName
  on error
    return ""
  end try
end safeSystemAttribute

on firstExecutable(candidates)
  repeat with candidateValue in candidates
    set candidatePath to contents of candidateValue as text
    if candidatePath is not "" then
      try
        do shell script "/bin/test -x " & quoted form of candidatePath
        return candidatePath
      end try
    end if
  end repeat
  return ""
end firstExecutable

on loginShellExecutable(commandName)
  try
    set candidatePath to do shell script "/bin/zsh -lc " & quoted form of ("command -v " & commandName)
    return my firstExecutable({candidatePath})
  on error
    return ""
  end try
end loginShellExecutable

on resolveNodePath()
  set resourcesPath to my appResourcesPath()
  set bundledNodePath to resourcesPath & "runtime/node/bin/node"
  set homePath to POSIX path of (path to home folder)
  set overridePath to my safeSystemAttribute("OCX_NODE_PATH")
  set directPath to my firstExecutable({bundledNodePath, overridePath, homePath & ".local/bin/node", homePath & ".hermes/node/bin/node", homePath & ".volta/bin/node", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"})
  if directPath is not "" then return directPath
  return my loginShellExecutable("node")
end resolveNodePath

on resolveOpenCodexPath()
  set homePath to POSIX path of (path to home folder)
  set overridePath to my safeSystemAttribute("OCX_OPEN_CODEX_PATH")
  set directPath to my firstExecutable({overridePath, homePath & ".local/bin/opencodex", homePath & ".hermes/node/bin/opencodex", "/opt/homebrew/bin/opencodex", "/usr/local/bin/opencodex"})
  if directPath is not "" then return directPath
  return my loginShellExecutable("opencodex")
end resolveOpenCodexPath

on resolveCodexPath()
  set homePath to POSIX path of (path to home folder)
  set overridePath to my safeSystemAttribute("OCX_CODEX_PATH")
  set directPath to my firstExecutable({overridePath, homePath & ".hermes/node/bin/codex", homePath & ".local/bin/codex", "/opt/homebrew/bin/codex", "/usr/local/bin/codex"})
  if directPath is not "" then return directPath
  return my loginShellExecutable("codex")
end resolveCodexPath

on run
  set choice to choose from list {"选择 JSON 文件", "选择文件夹"} with prompt "选择导入来源" default items {"选择 JSON 文件"}
  if choice is false then return
  if item 1 of choice is "选择 JSON 文件" then
    set selectedItem to choose file of type {"public.json"} with prompt "选择账号导出 JSON"
  else
    set selectedItem to choose folder with prompt "选择包含账号 JSON 的文件夹"
  end if
  my runImport(selectedItem)
end run

on open droppedItems
  if (count of droppedItems) is not 1 then
    display alert "一次只能导入一个文件或文件夹" as critical
    return
  end if
  my runImport(item 1 of droppedItems)
end open

on runImport(inputAlias)
  set nodePath to my resolveNodePath()
  if nodePath is "" then
    display alert "应用不完整" message "应用内置的 Node.js 运行时不可用，请重新安装完整应用。" as critical
    return
  end if

  set resourcesPath to my appResourcesPath()
  set runnerPath to resourcesPath & "runtime/bin/ocx-import-macos.mjs"
  set cliPath to resourcesPath & "runtime/bin/ocx-import.mjs"
  try
    do shell script "/bin/test -f " & quoted form of runnerPath & " && /bin/test -f " & quoted form of cliPath
  on error
    display alert "应用不完整" message "未找到应用内置的导入运行时，请重新下载应用。" as critical
    return
  end try

  set inputPath to POSIX path of inputAlias
  set commandText to quoted form of nodePath & " " & quoted form of runnerPath & " --input " & quoted form of inputPath & " --cli " & quoted form of cliPath
  set opencodexPath to my resolveOpenCodexPath()
  if opencodexPath is not "" then set commandText to commandText & " --opencodex " & quoted form of opencodexPath
  set codexPath to my resolveCodexPath()
  if codexPath is not "" then set commandText to commandText & " --codex " & quoted form of codexPath
  if routeFlag is not "" then set commandText to commandText & " " & routeFlag
  try
    display notification "正在校验、导入并重载 OpenCodex，完成后会弹出结果。" with title "OpenCodex Account Importer"
  end try
  try
    set safeSummary to do shell script commandText
    display dialog safeSummary with title "OpenCodex Account Importer" buttons {"完成"} default button "完成"
  on error safeMessage number errorNumber
    display alert "导入未完成" message safeMessage as critical
  end try
end runImport
