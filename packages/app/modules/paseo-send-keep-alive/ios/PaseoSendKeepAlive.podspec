require 'json'

Pod::Spec.new do |s|
  s.name           = 'PaseoSendKeepAlive'
  s.version        = '0.1.0'
  s.summary        = 'Keeps photo sends going after Paseo leaves the screen'
  s.description    = 'Keeps photo sends going after Paseo leaves the screen'
  s.license        = 'Apache-2.0'
  s.author         = 'Paseo'
  s.homepage       = 'https://paseo.sh'
  s.platforms      = { :ios => '13.4' }
  s.swift_version  = '5.4'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
