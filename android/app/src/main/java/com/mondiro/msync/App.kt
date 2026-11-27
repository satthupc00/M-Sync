package com.mondiro.msync

import android.app.Application

class App : Application() {
    lateinit var engine: Engine
    lateinit var updater: Updater

    override fun onCreate() {
        super.onCreate()
        instance = this
        engine = Engine(this)
        updater = Updater(this)
    }

    companion object {
        lateinit var instance: App
    }
}
