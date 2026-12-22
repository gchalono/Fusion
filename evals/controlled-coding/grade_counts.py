"""Count outer unittest cases, not individual subtest failure events."""
import unittest


class CountingResult(unittest.TextTestResult):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs)
        self.cases = {}
        self.not_passed = set()

    def startTest(self,test):
        self.cases[id(test)] = test
        super().startTest(test)

    def addFailure(self,test,err):
        self.not_passed.add(id(test))
        super().addFailure(test,err)

    def addError(self,test,err):
        self.not_passed.add(id(test))
        super().addError(test,err)

    def addSubTest(self,test,subtest,err):
        if err is not None:
            self.not_passed.add(id(test))
        super().addSubTest(test,subtest,err)

    def addSkip(self,test,reason):
        self.not_passed.add(id(getattr(test,'test_case',test)))
        super().addSkip(test,reason)

    def addExpectedFailure(self,test,err):
        self.not_passed.add(id(test))
        super().addExpectedFailure(test,err)

    def addUnexpectedSuccess(self,test):
        self.not_passed.add(id(test))
        super().addUnexpectedSuccess(test)

    @property
    def passed_cases(self):
        return len(self.cases.keys()-self.not_passed)
