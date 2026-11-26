package com.financasdocasal.app

import android.app.Application
import com.financasdocasal.app.di.AppContainer

class FinancasApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}
