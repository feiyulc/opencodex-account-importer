property nodePath : "__NODE_PATH__"
property runnerPath : "__RUNNER_PATH__"
property cliPath : "__CLI_PATH__"
property opencodexPath : "__OPENCODEX_PATH__"
property routeFlag : "__ROUTE_FLAG__"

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
  set inputPath to POSIX path of inputAlias
  set commandText to quoted form of nodePath & " " & quoted form of runnerPath & " --input " & quoted form of inputPath & " --cli " & quoted form of cliPath
  if opencodexPath is not "" then set commandText to commandText & " --opencodex " & quoted form of opencodexPath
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
